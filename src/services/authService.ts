import { User as SupabaseUser } from '@supabase/supabase-js';
import { dexieDB } from '../db/dexieDB';
import { supabase as sharedSupabaseClient, isSupabaseConfigured } from '../lib/supabase';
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
const SAVED_ACCOUNTS_KEY = 'aura_saved_accounts_v2';
const USER_PROFILE_SNAPSHOT_PREFIX = 'aura_user_snapshot_v1_';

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

/**
 * Hash password locally with SHA-256 for secure client-side vault storage
 */
async function hashPassword(plain: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(plain));
      const hashArray = Array.from(new Uint8Array(buffer));
      return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch {}
  }
  // Simple fallback hash if crypto.subtle is unavailable
  let hash = 0;
  for (let i = 0; i < plain.length; i++) {
    hash = (hash << 5) - hash + plain.charCodeAt(i);
    hash |= 0;
  }
  return `hash_${Math.abs(hash)}`;
}

class AuthService {
  private static instance: AuthService;
  private currentUser: AuthUser | null = null;
  private listeners: Set<(user: AuthUser | null) => void> = new Set();
  private savedAccountListeners: Set<(accounts: SavedAccount[]) => void> = new Set();
  private initialized = false;

  private constructor() {
    this.restoreSessionSync();
  }

  public static getInstance(): AuthService {
    if (!AuthService.instance) {
      AuthService.instance = new AuthService();
    }
    return AuthService.instance;
  }

  /**
   * Synchronous immediate session restoration from persistent storage
   */
  private restoreSessionSync(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(VAULT_SESSION_KEY);
      if (raw) {
        this.currentUser = JSON.parse(raw);
      }
    } catch (e) {
      console.warn('[AuthService] Error restoring session:', e);
    }
  }

  /**
   * Initialize and synchronize with Supabase (if configured)
   */
  public async init(): Promise<AuthUser | null> {
    if (this.initialized) return this.currentUser;
    this.initialized = true;

    if (supabaseClient) {
      try {
        const { data: { session } } = await supabaseClient.auth.getSession();
        if (session?.user) {
          this.currentUser = this.mapSupabaseUser(session.user);
          this.saveSession(this.currentUser);
        }

        supabaseClient.auth.onAuthStateChange((event, session) => {
          if (session?.user) {
            this.currentUser = this.mapSupabaseUser(session.user);
            this.saveSession(this.currentUser);
            this.notifyListeners();
            if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
              userSyncService.triggerFullSync(session.user.id).catch(() => {});
            }
          } else if (event === 'SIGNED_OUT') {
            // ONLY wipe session if Supabase explicitly fired a user-initiated SIGNED_OUT event
            if (this.currentUser && !this.currentUser.isGuest) {
              this.currentUser = null;
              this.clearSession();
              this.notifyListeners();
            }
          }
        });
      } catch (err) {
        console.warn('[AuthService] Supabase session check error, using local vault:', err);
      }
    }

    // If still no user, ensure local session is checked
    if (!this.currentUser) {
      this.restoreSessionSync();
    }

    // Check IndexedDB backup if localStorage is empty or cleared
    if (!this.currentUser) {
      try {
        const idbSession = await dexieDB.settings.get(VAULT_SESSION_KEY);
        if (idbSession && idbSession.value) {
          const restoredUser = idbSession.value as AuthUser;
          this.currentUser = restoredUser;
          this.saveSession(restoredUser);
        }
      } catch {}
    }

    // Synchronize user accounts list between LocalStorage and IndexedDB
    try {
      const localUsers = this.getVaultUsers();
      if (localUsers.length === 0) {
        const idbUsers = await dexieDB.settings.get(VAULT_USERS_KEY);
        if (idbUsers && idbUsers.value && Array.isArray(idbUsers.value)) {
          this.saveVaultUsers(idbUsers.value);
        }
      } else {
        dexieDB.settings.put({ key: VAULT_USERS_KEY, value: localUsers }).catch(() => {});
      }
    } catch {}

    // Synchronize saved device accounts between LocalStorage and IndexedDB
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

    // Ensure current user is also persisted in saved accounts list
    if (this.currentUser) {
      this.saveAccountToHistory(this.currentUser);
    }

    return this.currentUser;
  }

  public getCurrentUser(): AuthUser | null {
    if (!this.currentUser) {
      this.restoreSessionSync();
    }
    return this.currentUser;
  }

  /**
   * Sign In with Email or Username and Password
   */
  public async signIn(emailOrUsername: string, password: string): Promise<{ user: AuthUser | null; error: string | null }> {
    const cleanId = emailOrUsername.trim().toLowerCase();
    if (!cleanId || !password) {
      return { user: null, error: 'يرجى إدخال البريد الإلكتروني أو اسم المستخدم وكلمة المرور' };
    }

    // 1. Try Supabase Auth first if available
    if (supabaseClient && isSupabaseConfigured() && cleanId.includes('@')) {
      try {
        const { data, error } = await supabaseClient.auth.signInWithPassword({
          email: cleanId,
          password,
        });

        if (!error && data.user) {
          let user = this.mapSupabaseUser(data.user);
          // Fetch/sync profile from Postgres user_profiles table
          try {
            const { data: prof } = await supabaseClient
              .from('user_profiles')
              .select('name, avatar_url')
              .eq('id', data.user.id)
              .maybeSingle();
            if (prof?.name) {
              user = { ...user, name: prof.name, avatarUrl: prof.avatar_url || user.avatarUrl };
            } else {
              await supabaseClient.from('user_profiles').upsert({
                id: user.id,
                email: user.email,
                name: user.name,
                avatar_url: user.avatarUrl || null,
                updated_at: new Date().toISOString(),
              });
            }
          } catch {}
          await this.upsertVaultCredential({
            id: user.id,
            email: user.email,
            name: user.name,
            password,
            avatarUrl: user.avatarUrl,
            createdAt: user.createdAt,
          });
          this.setCurrentUser(user);
          userSyncService.triggerFullSync(user.id).catch(() => {});
          return { user, error: null };
        }

        if (error) {
          // Check if local vault has an account before showing cloud error
          const users = this.getVaultUsers();
          const pwdHash = await hashPassword(password);
          const foundLocal = users.find(
            (u) =>
              (u.email.toLowerCase() === cleanId || u.name.toLowerCase() === cleanId) &&
              u.passwordHash === pwdHash
          );

          if (foundLocal) {
            const user: AuthUser = {
              id: foundLocal.id,
              email: foundLocal.email,
              name: foundLocal.name,
              avatarUrl: foundLocal.avatarUrl,
              createdAt: foundLocal.createdAt,
            };
            this.setCurrentUser(user);
            return { user, error: null };
          }

          let msg = error.message;
          if (msg.includes('Invalid login credentials')) {
            msg = 'بيانات الدخول غير صحيحة، يرجى التأكد من البريد الإلكتروني وكلمة المرور';
          } else if (msg.includes('Email not confirmed')) {
            msg = 'يرجى تأكيد بريدك الإلكتروني عبر الرابط المرسل إليك أولاً';
          }
          return { user: null, error: msg };
        }
      } catch (e: any) {
        console.warn('[AuthService] Supabase sign-in warning, falling back to vault:', e);
      }
    }

    // 2. Local Vault Fallback verification
    try {
      const users = this.getVaultUsers();
      const pwdHash = await hashPassword(password);

      const found = users.find(
        (u) =>
          (u.email.toLowerCase() === cleanId || u.name.toLowerCase() === cleanId) &&
          u.passwordHash === pwdHash
      );

      if (!found) {
        return { user: null, error: 'بيانات الدخول غير صحيحة، يرجى التأكد من اسم المستخدم وكلمة المرور' };
      }

      const user: AuthUser = {
        id: found.id,
        email: found.email,
        name: found.name,
        avatarUrl: found.avatarUrl,
        createdAt: found.createdAt,
      };

      this.setCurrentUser(user);
      return { user, error: null };
    } catch (err: any) {
      return { user: null, error: err.message || 'حدث خطأ أثناء تسجيل الدخول' };
    }
  }

  /**
   * Create new account (Sign Up)
   */
  public async signUp(params: {
    email: string;
    password: string;
    name: string;
  }): Promise<{ user: AuthUser | null; error: string | null }> {
    const { email, password, name } = params;
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = name.trim();

    if (!cleanEmail || !password || !cleanName) {
      return { user: null, error: 'جميع الحقول مطلوبة لإنشاء الحساب' };
    }

    if (password.length < 6) {
      return { user: null, error: 'يجب أن تتكون كلمة المرور من 6 خانات على الأقل' };
    }

    // 1. Try Supabase Auth if available
    if (supabaseClient && isSupabaseConfigured() && cleanEmail.includes('@')) {
      try {
        const { data, error } = await supabaseClient.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            data: { name: cleanName },
          },
        });

        if (!error && data.user) {
          const user = this.mapSupabaseUser(data.user, cleanName);
          await this.upsertVaultCredential({
            id: user.id,
            email: user.email,
            name: user.name,
            password,
            avatarUrl: user.avatarUrl,
            createdAt: user.createdAt,
          });
          if (data.session) {
            try {
              await supabaseClient.from('user_profiles').upsert({
                id: user.id,
                email: user.email,
                name: user.name,
                avatar_url: user.avatarUrl || null,
                updated_at: new Date().toISOString(),
              });
            } catch {}
            this.setCurrentUser(user);
            userSyncService.triggerFullSync(user.id).catch(() => {});
            return { user, error: null };
          }
          // Email confirmation required on Supabase: inform user clearly instead of silent local-only state
          return {
            user: null,
            error: 'تم إنشاء حسابك في قاعدة البيانات! يرجى تأكيد بريدك الإلكتروني عبر الرابط المرسل إليك ثم تسجيل الدخول.',
          };
        } else if (error) {
          console.warn('[AuthService] Supabase signup error:', error.message);
          let msg = error.message;
          if (msg.includes('User already registered') || msg.includes('already exists')) {
            msg = 'البريد الإلكتروني مسجل مسبقاً، يرجى تسجيل الدخول';
          } else if (msg.includes('Password should be at least')) {
            msg = 'يجب أن تتكون كلمة المرور من 6 خانات على الأقل';
          }
          return { user: null, error: msg };
        }
      } catch (e: any) {
        console.warn('[AuthService] Supabase signup exception, falling back to vault:', e);
      }
    }

    // 2. Local Vault Registration
    try {
      const users = this.getVaultUsers();
      const existing = users.find(
        (u) => u.email.toLowerCase() === cleanEmail || u.name.toLowerCase() === cleanName.toLowerCase()
      );

      if (existing) {
        return { user: null, error: 'البريد الإلكتروني أو اسم المستخدم مسجل مسبقاً' };
      }

      const pwdHash = await hashPassword(password);
      const newId = `user_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const newUserRecord: StoredVaultUser = {
        id: newId,
        email: cleanEmail,
        name: cleanName,
        passwordHash: pwdHash,
        createdAt: new Date().toISOString(),
      };

      users.push(newUserRecord);
      this.saveVaultUsers(users);

      const user: AuthUser = {
        id: newUserRecord.id,
        email: newUserRecord.email,
        name: newUserRecord.name,
        createdAt: newUserRecord.createdAt,
      };

      this.setCurrentUser(user);
      return { user, error: null };
    } catch (err: any) {
      return { user: null, error: err.message || 'حدث خطأ أثناء إنشاء الحساب' };
    }
  }

  /**
   * Guest instant login
   */
  public continueAsGuest(): AuthUser {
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
   * Sign Out
   */
  public async signOut(): Promise<void> {
    if (supabaseClient) {
      try {
        await supabaseClient.auth.signOut();
      } catch {}
    }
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

  public isOwnerAuthenticated(): boolean {
    const user = this.getCurrentUser();
    if (!user || user.isGuest) return false;
    return true;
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
