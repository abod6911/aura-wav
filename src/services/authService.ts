import { User as SupabaseUser } from '@supabase/supabase-js';
import { dexieDB } from '../db/dexieDB';
import { supabase as sharedSupabaseClient, isSupabaseConfigured } from '../lib/supabase';
import { AUTH_ENDPOINTS } from '../config/api';
import { userSyncService } from './userSyncService';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string;
  isGuest?: boolean;
  createdAt: string;
}

export interface SavedAccount {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string;
  isGuest?: boolean;
  lastLoginAt: string;
}

interface StoredVaultUser {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  avatarUrl?: string;
  createdAt: string;
}

const VAULT_USERS_KEY = 'aura_auth_users_vault_v1';
const VAULT_SESSION_KEY = 'aura_auth_active_session_v1';
const AUTH_TOKEN_KEY = 'aura_auth_token_v1';
const SAVED_ACCOUNTS_KEY = 'aura_saved_accounts_v2';
const USER_PROFILE_SNAPSHOT_PREFIX = 'aura_user_snapshot_v1_';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isArabicUi(): boolean {
  return typeof document !== 'undefined' && document.documentElement?.getAttribute('lang') === 'ar';
}

interface WorkerAuthPayload {
  token?: string;
  user?: {
    id: string;
    email: string;
    name?: string | null;
  };
  error?: string;
}

export interface UserAccountDataSnapshot {
  favorites?: string[];
  eqGains?: [number, number, number, number, number];
  activeEqPreset?: string;
  bassBoost?: number;
  automixEnabled?: boolean;
  automixDuration?: number;
  shuffle?: boolean;
  repeatMode?: string;
  language?: 'ar' | 'en';
  lastTrackId?: string;
  lastTrackPosition?: number;
  updatedAt: string;
}

const supabaseClient = sharedSupabaseClient;

const PBKDF2_PREFIX = 'pbkdf2_sha256';
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_SALT_BYTES = 16;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim();
  const buffer = new ArrayBuffer(Math.floor(clean.length / 2));
  const out = new Uint8Array(buffer);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function requireWebCrypto(): Crypto {
  if (typeof crypto === 'undefined' || !crypto.subtle || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Web Crypto API (PBKDF2) is required for secure credential hashing.');
  }
  return crypto;
}

async function derivePbkdf2Hex(plain: string, saltBytes: Uint8Array<ArrayBuffer>, iterations: number): Promise<string> {
  const webCrypto = requireWebCrypto();
  const keyMaterial = await webCrypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(plain),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await webCrypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBytes,
      iterations,
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(derivedBits));
}

/**
 * Hash password locally with Web Crypto PBKDF2 (SHA-256) and a per-user random salt.
 * Fails closed if Web Crypto is unavailable (no non-cryptographic fallback).
 */
export async function hashPassword(plain: string): Promise<string> {
  const webCrypto = requireWebCrypto();
  const saltBuffer = new ArrayBuffer(PBKDF2_SALT_BYTES);
  const salt = new Uint8Array(saltBuffer);
  webCrypto.getRandomValues(salt);
  const derivedHex = await derivePbkdf2Hex(plain, salt, PBKDF2_ITERATIONS);
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${derivedHex}`;
}

/**
 * Verify password against stored PBKDF2 hash (or migrate legacy 64-char SHA-256 hashes).
 */
export async function verifyPassword(
  plain: string,
  storedHash: string
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (!storedHash || typeof storedHash !== 'string') {
    return { valid: false, needsRehash: false };
  }

  if (storedHash.startsWith(`${PBKDF2_PREFIX}$`)) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) return { valid: false, needsRehash: false };
    const iterations = parseInt(parts[1], 10);
    const saltHex = parts[2];
    const expectedHex = parts[3];
    if (!Number.isFinite(iterations) || iterations < 10_000 || !saltHex || !expectedHex) {
      return { valid: false, needsRehash: false };
    }
    const candidateHex = await derivePbkdf2Hex(plain, hexToBytes(saltHex), iterations);
    return { valid: constantTimeEqualHex(candidateHex, expectedHex), needsRehash: false };
  }

  // Legacy unsalted SHA-256 verification strictly for transparent upgrade to PBKDF2 on sign-in
  if (/^[0-9a-f]{64}$/i.test(storedHash)) {
    const webCrypto = requireWebCrypto();
    const buffer = await webCrypto.subtle.digest('SHA-256', new TextEncoder().encode(plain));
    const legacyHex = bytesToHex(new Uint8Array(buffer));
    const valid = constantTimeEqualHex(legacyHex, storedHash.toLowerCase());
    return { valid, needsRehash: valid };
  }

  // Reject any legacy non-cryptographic hashes (`hash_*`)
  return { valid: false, needsRehash: false };
}

/**
 * Strict fail-closed owner verification against VITE_OWNER_EMAIL.
 * Returns false whenever configured email is unset, blank, user is missing/guest, or emails differ.
 */
export function isAuthorizedOwner(user: AuthUser | null, configuredOwnerEmail?: string): boolean {
  const expectedEmail = (
    configuredOwnerEmail ??
    ((import.meta as any).env?.VITE_OWNER_EMAIL || '')
  )
    .trim()
    .toLowerCase();

  if (!expectedEmail || !user || user.isGuest || !user.email) {
    return false;
  }

  return user.email.trim().toLowerCase() === expectedEmail;
}

class AuthService {
  private static instance: AuthService;
  private currentUser: AuthUser | null = null;
  private listeners: Set<(user: AuthUser | null) => void> = new Set();
  private savedAccountListeners: Set<(accounts: SavedAccount[]) => void> = new Set();
  private initPromise: Promise<AuthUser | null> | null = null;

  private constructor() {
    this.restoreSessionSync();
  }

  public static getInstance(): AuthService {
    if (!AuthService.instance) {
      AuthService.instance = new AuthService();
    }
    return AuthService.instance;
  }

  public getAuthToken(): string | null {
    if (typeof window === 'undefined') return null;
    try {
      const token = localStorage.getItem(AUTH_TOKEN_KEY);
      return token && token.trim() ? token.trim() : null;
    } catch {
      return null;
    }
  }

  private setAuthToken(token: string): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(AUTH_TOKEN_KEY, token);
    } catch {}
  }

  private clearAuthToken(): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.removeItem(AUTH_TOKEN_KEY);
    } catch {}
  }

  private mapWorkerUser(
    raw: { id: string; email: string; name?: string | null },
    existing?: AuthUser | null
  ): AuthUser {
    return {
      id: raw.id,
      email: raw.email.trim().toLowerCase(),
      name: raw.name?.trim() || existing?.name || raw.email.split('@')[0] || 'User',
      avatarUrl: existing?.id === raw.id ? existing.avatarUrl : undefined,
      isGuest: false,
      createdAt: existing?.id === raw.id ? existing.createdAt : new Date().toISOString(),
    };
  }

  private async readJsonSafe(res: Response): Promise<WorkerAuthPayload> {
    try {
      const data: unknown = await res.json();
      if (data && typeof data === 'object') {
        return data as WorkerAuthPayload;
      }
      return {};
    } catch {
      return {};
    }
  }

  /** Test-only helper to reset cached init state between test cases. */
  public __resetForTests(): void {
    this.initPromise = null;
    this.currentUser = null;
  }

  /**
   * Synchronous immediate session restoration from persistent storage.
   * Non-guest sessions are only restored if a JWT token is present.
   */
  private restoreSessionSync(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(VAULT_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as AuthUser;
        if (parsed?.isGuest || this.getAuthToken()) {
          this.currentUser = parsed;
        }
      }
    } catch (e) {
      console.warn('[AuthService] Error restoring session:', e);
    }
  }

  /**
   * Initialize and verify persisted JWT session against Cloudflare Worker GET /api/auth/me.
   */
  public async init(): Promise<AuthUser | null> {
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      if (!this.currentUser) {
        this.restoreSessionSync();
      }

      // Restore saved accounts list from IndexedDB if localStorage is empty
      try {
        const savedAccounts = this.getSavedAccounts();
        const idbSaved = await dexieDB.settings.get(SAVED_ACCOUNTS_KEY);
        if (savedAccounts.length === 0 && idbSaved?.value && Array.isArray(idbSaved.value)) {
          localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(idbSaved.value));
          this.notifySavedAccountListeners();
        } else if (savedAccounts.length > 0) {
          dexieDB.settings.put({ key: SAVED_ACCOUNTS_KEY, value: savedAccounts }).catch(() => {});
        }
      } catch {}

      // Keep explicit guest sessions intact without requiring a backend JWT
      if (this.currentUser?.isGuest) {
        this.saveAccountToHistory(this.currentUser);
        return this.currentUser;
      }

      // Check IndexedDB backup for a guest session if localStorage was empty and no token exists
      const token = this.getAuthToken();
      if (!token) {
        try {
          const idbSession = await dexieDB.settings.get(VAULT_SESSION_KEY);
          const restored = idbSession?.value as AuthUser | undefined;
          if (restored?.isGuest) {
            this.currentUser = restored;
            this.saveSession(restored);
            this.saveAccountToHistory(restored);
            return restored;
          }
        } catch {}

        // No JWT token present: ensure any stale non-guest session is cleared
        if (this.currentUser && !this.currentUser.isGuest) {
          this.currentUser = null;
          this.clearSession();
          this.notifyListeners();
        }
        return null;
      }

      // Verify JWT token via Cloudflare Worker /api/auth/me
      try {
        const res = await fetch(AUTH_ENDPOINTS.me, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        if (res.ok) {
          const data = await this.readJsonSafe(res);
          if (data.user?.id && data.user?.email) {
            const verifiedUser = this.mapWorkerUser(data.user, this.currentUser);
            this.currentUser = verifiedUser;
            this.saveSession(verifiedUser);
            this.saveAccountToHistory(verifiedUser);
            this.notifyListeners();
            return verifiedUser;
          }
        }

        if (res.status === 401) {
          this.currentUser = null;
          this.clearSession();
          this.notifyListeners();
          return null;
        }
      } catch (err) {
        // Offline / network error: preserve cached user so offline playback continues working
        console.warn('[AuthService] /api/auth/me unreachable, keeping cached session if available:', err);
      }

      if (this.currentUser) {
        this.saveAccountToHistory(this.currentUser);
        return this.currentUser;
      }

      return null;
    })();

    return this.initPromise;
  }

  public getCurrentUser(): AuthUser | null {
    if (!this.currentUser) {
      this.restoreSessionSync();
    }
    return this.currentUser;
  }

  /**
   * Sign In via Cloudflare Worker POST /api/auth/login
   */
  public async signIn(emailOrUsername: string, password: string): Promise<{ user: AuthUser | null; error: string | null }> {
    const cleanEmail = emailOrUsername.trim().toLowerCase();
    const ar = isArabicUi();
    if (!cleanEmail || !password) {
      return {
        user: null,
        error: ar ? 'يرجى إدخال البريد الإلكتروني وكلمة المرور' : 'Please enter your email and password',
      };
    }

    try {
      const res = await fetch(AUTH_ENDPOINTS.login, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, password }),
      });

      const data = await this.readJsonSafe(res);

      if (!res.ok) {
        if (res.status === 401) {
          return {
            user: null,
            error: ar ? 'البريد الإلكتروني أو كلمة المرور غير صحيحة' : 'Wrong email or password',
          };
        }
        return {
          user: null,
          error: data.error || (ar ? 'تعذر تسجيل الدخول، يرجى المحاولة مجدداً' : 'Unable to sign in. Please try again.'),
        };
      }

      if (!data.token || !data.user?.id || !data.user?.email) {
        return {
          user: null,
          error: ar ? 'استجابة غير صالحة من خادم المصادقة' : 'Invalid response from auth server.',
        };
      }

      const user = this.mapWorkerUser(data.user);
      this.setAuthToken(data.token);
      this.setCurrentUser(user);
      userSyncService.triggerFullSync(user.id).catch(() => {});
      return { user, error: null };
    } catch (err) {
      console.error('[AuthService] Login request failed:', err);
      return {
        user: null,
        error: ar
          ? 'تعذر الاتصال بخادم تسجيل الدخول، تحقق من الإنترنت أو رابط الخادم'
          : 'Could not connect to the auth server. Please check your internet connection.',
      };
    }
  }

  /**
   * Create new account via Cloudflare Worker POST /api/auth/register
   */
  public async signUp(params: {
    email: string;
    password: string;
    name: string;
  }): Promise<{ user: AuthUser | null; error: string | null }> {
    const { email, password, name } = params;
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = name.trim();
    const ar = isArabicUi();

    if (!cleanEmail || !password || !cleanName) {
      return {
        user: null,
        error: ar ? 'جميع الحقول مطلوبة لإنشاء الحساب' : 'All fields are required to create an account',
      };
    }

    if (!EMAIL_REGEX.test(cleanEmail)) {
      return {
        user: null,
        error: ar ? 'يرجى إدخال بريد إلكتروني صحيح' : 'Please enter a valid email address',
      };
    }

    if (password.length < 6) {
      return {
        user: null,
        error: ar ? 'يجب أن تتكون كلمة المرور من 6 خانات على الأقل' : 'Password must be at least 6 characters long',
      };
    }

    try {
      const res = await fetch(AUTH_ENDPOINTS.register, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, password, name: cleanName }),
      });

      const data = await this.readJsonSafe(res);

      if (!res.ok) {
        if (res.status === 409) {
          return {
            user: null,
            error: ar ? 'البريد الإلكتروني مسجل مسبقاً' : 'Email already registered',
          };
        }
        return {
          user: null,
          error: data.error || (ar ? 'فشل إنشاء الحساب، يرجى المحاولة مجدداً' : 'Account creation failed. Please try again.'),
        };
      }

      if (!data.token || !data.user?.id || !data.user?.email) {
        return {
          user: null,
          error: ar ? 'استجابة غير صالحة من خادم المصادقة' : 'Invalid response from auth server.',
        };
      }

      const user = this.mapWorkerUser(data.user);
      this.setAuthToken(data.token);
      this.setCurrentUser(user);
      userSyncService.triggerFullSync(user.id).catch(() => {});
      return { user, error: null };
    } catch (err) {
      console.error('[AuthService] Register request failed:', err);
      return {
        user: null,
        error: ar
          ? 'تعذر الاتصال بخادم التسجيل، تحقق من الإنترنت أو رابط الخادم'
          : 'Could not connect to the auth server. Please check your internet connection.',
      };
    }
  }

  /**
   * Guest instant login
   */
  public continueAsGuest(): AuthUser {
    this.clearAuthToken();
    const guestUser: AuthUser = {
      id: 'guest_user',
      email: 'guest@aurawav.app',
      name: 'ضيف AURA',
      isGuest: true,
      createdAt: new Date().toISOString(),
    };
    this.setCurrentUser(guestUser);
    return guestUser;
  }

  /**
   * Sign Out via Cloudflare Worker POST /api/auth/logout and clear local JWT + session
   */
  public async signOut(): Promise<void> {
    const token = this.getAuthToken();
    try {
      await fetch(AUTH_ENDPOINTS.logout, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
    } catch {}
    this.initPromise = null;
    this.currentUser = null;
    this.clearSession();
    this.notifyListeners();
  }

  public getSavedAccounts(): SavedAccount[] {
    if (typeof window === 'undefined') return [];
    try {
      const raw = localStorage.getItem(SAVED_ACCOUNTS_KEY);
      if (raw) return JSON.parse(raw);
    } catch {}
    return [];
  }

  public saveAccountToHistory(user: AuthUser): void {
    if (typeof window === 'undefined' || !user || !user.id) return;
    try {
      const current = this.getSavedAccounts().filter((a) => a.id !== user.id && a.email !== user.email);
      const updated: SavedAccount[] = [
        {
          id: user.id,
          email: user.email,
          name: user.name,
          avatarUrl: user.avatarUrl,
          isGuest: user.isGuest,
          lastLoginAt: new Date().toISOString(),
        },
        ...current,
      ].slice(0, 10);
      localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(updated));
      dexieDB.settings.put({ key: SAVED_ACCOUNTS_KEY, value: updated }).catch(() => {});
      this.notifySavedAccountListeners();
    } catch {}
  }

  public removeSavedAccount(accountId: string): void {
    if (typeof window === 'undefined') return;
    try {
      const updated = this.getSavedAccounts().filter((a) => a.id !== accountId);
      localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(updated));
      dexieDB.settings.put({ key: SAVED_ACCOUNTS_KEY, value: updated }).catch(() => {});
      this.notifySavedAccountListeners();
    } catch {}
  }

  public onSavedAccountsChange(callback: (accounts: SavedAccount[]) => void): () => void {
    this.savedAccountListeners.add(callback);
    callback(this.getSavedAccounts());
    return () => {
      this.savedAccountListeners.delete(callback);
    };
  }

  private notifySavedAccountListeners(): void {
    const accounts = this.getSavedAccounts();
    for (const listener of this.savedAccountListeners) {
      try {
        listener(accounts);
      } catch {}
    }
  }

  /**
   * Update active user's profile info (e.g. display name) and persist across all stores + Supabase
   */
  public async updateProfile(updates: { name?: string; avatarUrl?: string }): Promise<AuthUser | null> {
    const cur = this.getCurrentUser();
    if (!cur) return null;

    const cleanName = updates.name?.trim() || cur.name;
    const updatedUser: AuthUser = {
      ...cur,
      name: cleanName,
      avatarUrl: updates.avatarUrl !== undefined ? updates.avatarUrl : cur.avatarUrl,
    };

    if (supabaseClient && isSupabaseConfigured() && !cur.isGuest) {
      try {
        await supabaseClient.auth.updateUser({
          data: { name: cleanName, full_name: cleanName, avatar_url: updatedUser.avatarUrl },
        });
        await supabaseClient.from('user_profiles').upsert({
          id: cur.id,
          email: cur.email,
          name: cleanName,
          avatar_url: updatedUser.avatarUrl || null,
          updated_at: new Date().toISOString(),
        });
      } catch {}
    }

    // Update local vault user record
    const users = this.getVaultUsers();
    const idx = users.findIndex((u) => u.id === cur.id || u.email.toLowerCase() === cur.email.toLowerCase());
    if (idx !== -1) {
      users[idx] = { ...users[idx], name: cleanName, avatarUrl: updatedUser.avatarUrl };
      this.saveVaultUsers(users);
    }

    this.setCurrentUser(updatedUser);
    return updatedUser;
  }

  /**
   * Persist per-user preferences & playback snapshot so switching accounts restores each user's personal state
   */
  public saveUserSnapshot(userId: string, snapshot: Omit<UserAccountDataSnapshot, 'updatedAt'>): void {
    if (typeof window === 'undefined' || !userId) return;
    const key = `${USER_PROFILE_SNAPSHOT_PREFIX}${userId}`;
    const payload: UserAccountDataSnapshot = {
      ...snapshot,
      updatedAt: new Date().toISOString(),
    };
    try {
      localStorage.setItem(key, JSON.stringify(payload));
    } catch {}
    try {
      dexieDB.settings.put({ key, value: payload }).catch(() => {});
    } catch {}
  }

  public async loadUserSnapshot(userId: string): Promise<UserAccountDataSnapshot | null> {
    if (typeof window === 'undefined' || !userId) return null;
    const key = `${USER_PROFILE_SNAPSHOT_PREFIX}${userId}`;
    try {
      const raw = localStorage.getItem(key);
      if (raw) return JSON.parse(raw) as UserAccountDataSnapshot;
    } catch {}
    try {
      const idb = await dexieDB.settings.get(key);
      if (idb?.value) return idb.value as UserAccountDataSnapshot;
    } catch {}
    return null;
  }

  private async upsertVaultCredential(params: {
    id: string;
    email: string;
    name: string;
    password: string;
    avatarUrl?: string;
    createdAt: string;
  }): Promise<void> {
    try {
      const pwdHash = await hashPassword(params.password);
      const users = this.getVaultUsers();
      const idx = users.findIndex(
        (u) => u.id === params.id || u.email.toLowerCase() === params.email.toLowerCase()
      );
      const record: StoredVaultUser = {
        id: params.id,
        email: params.email.toLowerCase(),
        name: params.name,
        passwordHash: pwdHash,
        avatarUrl: params.avatarUrl,
        createdAt: params.createdAt,
      };
      if (idx !== -1) {
        users[idx] = record;
      } else {
        users.push(record);
      }
      this.saveVaultUsers(users);
    } catch {}
  }

  public switchAccount(user: AuthUser): void {
    this.setCurrentUser(user);
  }

  public onAuthStateChange(callback: (user: AuthUser | null) => void): () => void {
    this.listeners.add(callback);
    callback(this.currentUser);
    return () => {
      this.listeners.delete(callback);
    };
  }

  public setCurrentUser(user: AuthUser): void {
    this.currentUser = user;
    this.saveSession(user);
    this.saveAccountToHistory(user);
    this.notifyListeners();
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.currentUser);
      } catch (e) {
        console.error('[AuthService] Listener error:', e);
      }
    }
  }

  private saveSession(user: AuthUser): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(VAULT_SESSION_KEY, JSON.stringify(user));
    } catch {}
    try {
      dexieDB.settings.put({ key: VAULT_SESSION_KEY, value: user }).catch(() => {});
    } catch {}
  }

  private clearSession(): void {
    this.clearAuthToken();
    if (typeof window === 'undefined') return;
    try {
      localStorage.removeItem(VAULT_SESSION_KEY);
    } catch {}
    try {
      dexieDB.settings.delete(VAULT_SESSION_KEY).catch(() => {});
    } catch {}
  }

  private getVaultUsers(): StoredVaultUser[] {
    if (typeof window === 'undefined') return [];
    try {
      const raw = localStorage.getItem(VAULT_USERS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  private saveVaultUsers(users: StoredVaultUser[]): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(VAULT_USERS_KEY, JSON.stringify(users));
    } catch {}
    try {
      dexieDB.settings.put({ key: VAULT_USERS_KEY, value: users }).catch(() => {});
    } catch {}
  }

  public isOwnerAuthenticated(configuredOwnerEmail?: string): boolean {
    return isAuthorizedOwner(this.getCurrentUser(), configuredOwnerEmail);
  }

  private mapSupabaseUser(user: SupabaseUser, fallbackName?: string): AuthUser {
    const meta = user.user_metadata || {};
    return {
      id: user.id, // Raw UUID for Supabase RLS and DB compatibility
      email: user.email || '',
      name: meta.name || meta.full_name || fallbackName || user.email?.split('@')[0] || 'User',
      avatarUrl: meta.avatar_url || meta.picture,
      createdAt: user.created_at || new Date().toISOString(),
    };
  }
}

export const authService = AuthService.getInstance();
