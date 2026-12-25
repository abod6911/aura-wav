import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  generateSaltHex,
  hashPassword as workerHashPassword,
  signJwt,
  verifyJwt,
  verifyPassword as workerVerifyPassword,
} from '../../worker/src/crypto';
import worker from '../../worker/src/index';
import type { D1Database, Env, UserRow } from '../../worker/src/env';
import { authService } from '../services/authService';
import { AUTH_ENDPOINTS } from '../config/api';

function createMockD1(): { db: D1Database; users: Map<string, UserRow> } {
  const users = new Map<string, UserRow>();

  const db: D1Database = {
    prepare(query: string) {
      let params: unknown[] = [];
      const stmt = {
        bind(...values: unknown[]) {
          params = values;
          return stmt;
        },
        async first<T = unknown>(): Promise<T | null> {
          if (/WHERE email = \?/i.test(query)) {
            const email = String(params[0] || '');
            for (const row of users.values()) {
              if (row.email === email) return { ...row } as unknown as T;
            }
            return null;
          }
          if (/WHERE id = \?/i.test(query)) {
            const id = String(params[0] || '');
            const row = users.get(id);
            return row ? ({ ...row } as unknown as T) : null;
          }
          return null;
        },
        async run<T = unknown>() {
          if (/INSERT INTO users/i.test(query)) {
            const [id, email, name, password_hash, salt] = params as [
              string,
              string,
              string | null,
              string,
              string,
            ];
            for (const existing of users.values()) {
              if (existing.email === email) {
                throw new Error('UNIQUE constraint failed: users.email');
              }
            }
            users.set(id, {
              id,
              email,
              name,
              password_hash,
              salt,
              created_at: new Date().toISOString(),
            });
          }
          return { results: [] as T[], success: true, meta: {} };
        },
        async all<T = unknown>() {
          return { results: Array.from(users.values()) as unknown as T[], success: true, meta: {} };
        },
      };
      return stmt;
    },
  };

  return { db, users };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe('Cloudflare Worker Web Crypto utilities', () => {
  const secret = 'test-super-secret-jwt-key-for-vitest-only';

  it('hashes passwords with PBKDF2-SHA256 and unique 16-byte salts', async () => {
    const salt1 = generateSaltHex();
    const salt2 = generateSaltHex();
    expect(salt1).toHaveLength(32);
    expect(salt2).toHaveLength(32);
    expect(salt1).not.toBe(salt2);

    const h1 = await workerHashPassword('MusicPass123!', salt1);
    const h2 = await workerHashPassword('MusicPass123!', salt2);
    expect(h1).toHaveLength(64);
    expect(h1).not.toBe(h2);

    expect(await workerVerifyPassword('MusicPass123!', salt1, h1)).toBe(true);
    expect(await workerVerifyPassword('WrongPassword', salt1, h1)).toBe(false);
    expect(await workerVerifyPassword('MusicPass123!', salt2, h1)).toBe(false);
  });

  it('signs and verifies HS256 JWTs, rejecting tampered or expired tokens', async () => {
    const token = await signJwt({ sub: 'uuid-1', email: 'a@b.com', name: 'Alice' }, secret, 600);
    const verified = await verifyJwt(token, secret);
    expect(verified).not.toBeNull();
    expect(verified?.sub).toBe('uuid-1');
    expect(verified?.email).toBe('a@b.com');
    expect(verified?.name).toBe('Alice');

    // Tampered payload
    const [h, p, s] = token.split('.');
    const tampered = `${h}.${p}x.${s}`;
    expect(await verifyJwt(tampered, secret)).toBeNull();

    // Wrong secret
    expect(await verifyJwt(token, 'different-secret')).toBeNull();

    // Expired token
    const expired = await signJwt({ sub: 'uuid-1', email: 'a@b.com', name: 'Alice' }, secret, -10);
    expect(await verifyJwt(expired, secret)).toBeNull();
  });
});

describe('Cloudflare Worker Auth API routes', () => {
  const createEnv = (): { env: Env; users: Map<string, UserRow> } => {
    const { db, users } = createMockD1();
    return {
      users,
      env: {
        DB: db,
        JWT_SECRET: 'unit-test-worker-jwt-secret-value',
        ALLOWED_ORIGINS: 'https://abod6911.github.io,http://localhost:5173',
      },
    };
  };

  it('handles OPTIONS CORS preflight for localhost and deployed origin', async () => {
    const { env } = createEnv();
    const res = await worker.fetch(
      new Request('https://worker.test/api/auth/login', {
        method: 'OPTIONS',
        headers: { Origin: 'https://abod6911.github.io' },
      }),
      env
    );
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://abod6911.github.io');
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
  });

  it('validates registration, normalizes email, rejects duplicates, logs in, verifies /me, and logs out', async () => {
    const { env, users } = createEnv();

    // Bad email
    const badEmailRes = await worker.fetch(
      new Request('https://worker.test/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
        body: JSON.stringify({ email: 'not-an-email', password: 'password123', name: 'Bad' }),
      }),
      env
    );
    expect(badEmailRes.status).toBe(400);

    // Short password
    const shortPassRes = await worker.fetch(
      new Request('https://worker.test/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
        body: JSON.stringify({ email: 'user@example.com', password: '123', name: 'Short' }),
      }),
      env
    );
    expect(shortPassRes.status).toBe(400);

    // Valid register
    const regRes = await worker.fetch(
      new Request('https://worker.test/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
        body: JSON.stringify({ email: '  Abod@Example.COM ', password: 'password123', name: 'Abod' }),
      }),
      env
    );
    expect(regRes.status).toBe(201);
    expect(regRes.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
    const regData = (await regRes.json()) as { token: string; user: { id: string; email: string; name: string } };
    expect(regData.token).toBeTruthy();
    expect(regData.user.email).toBe('abod@example.com');
    expect(regData.user.name).toBe('Abod');
    const storedRow = users.get(regData.user.id);
    expect(storedRow?.password_hash).not.toBe('password123');
    expect(storedRow?.salt).toHaveLength(32);

    // Duplicate email -> 409
    const dupRes = await worker.fetch(
      new Request('https://worker.test/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'abod@example.com', password: 'password123', name: 'Dup' }),
      }),
      env
    );
    expect(dupRes.status).toBe(409);

    // Login wrong password -> 401
    const badLoginRes = await worker.fetch(
      new Request('https://worker.test/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'abod@example.com', password: 'wrongpassword' }),
      }),
      env
    );
    expect(badLoginRes.status).toBe(401);

    // Login success -> 200
    const loginRes = await worker.fetch(
      new Request('https://worker.test/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'ABOD@example.com', password: 'password123' }),
      }),
      env
    );
    expect(loginRes.status).toBe(200);
    const loginData = (await loginRes.json()) as { token: string; user: { id: string; email: string; name: string } };
    expect(loginData.token).toBeTruthy();
    expect(loginData.user.id).toBe(regData.user.id);

    // GET /api/auth/me without token -> 401
    const noTokenRes = await worker.fetch(new Request('https://worker.test/api/auth/me'), env);
    expect(noTokenRes.status).toBe(401);

    // GET /api/auth/me with valid token -> 200
    const meRes = await worker.fetch(
      new Request('https://worker.test/api/auth/me', {
        headers: { Authorization: `Bearer ${loginData.token}` },
      }),
      env
    );
    expect(meRes.status).toBe(200);
    const meData = (await meRes.json()) as { user: { id: string; email: string; name: string } };
    expect(meData.user).toEqual(regData.user);

    // POST /api/auth/logout -> 200 { success: true }
    const logoutRes = await worker.fetch(
      new Request('https://worker.test/api/auth/logout', { method: 'POST' }),
      env
    );
    expect(logoutRes.status).toBe(200);
    expect(await logoutRes.json()).toEqual({ success: true });
  });
});

describe('Frontend authService Worker integration', () => {
  let mockStorage: Storage;

  beforeEach(() => {
    mockStorage = createMemoryStorage();
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', mockStorage);
    authService.__resetForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    authService.__resetForTests();
  });

  it('registers, logs in, verifies session via /api/auth/me, clears on 401, and logs out', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === AUTH_ENDPOINTS.register && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            token: 'jwt-register-token',
            user: { id: 'u1', email: 'test@aurawav.app', name: 'Tester' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === AUTH_ENDPOINTS.login && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}')) as { password?: string };
        if (body.password === 'wrong') {
          return new Response(JSON.stringify({ error: 'Wrong email or password' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            token: 'jwt-login-token',
            user: { id: 'u1', email: 'test@aurawav.app', name: 'Tester' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === AUTH_ENDPOINTS.me && init?.method === 'GET') {
        const headers = init.headers as Record<string, string>;
        if (headers?.Authorization === 'Bearer jwt-login-token') {
          return new Response(
            JSON.stringify({ user: { id: 'u1', email: 'test@aurawav.app', name: 'Tester' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ error: 'Invalid or expired session' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === AUTH_ENDPOINTS.logout && init?.method === 'POST') {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);

    // Register stores JWT
    const reg = await authService.signUp({
      email: 'test@aurawav.app',
      password: 'password123',
      name: 'Tester',
    });
    expect(reg.error).toBeNull();
    expect(reg.user?.email).toBe('test@aurawav.app');
    expect(mockStorage.getItem('aura_auth_token_v1')).toBe('jwt-register-token');

    // Failed login returns clear error
    const bad = await authService.signIn('test@aurawav.app', 'wrong');
    expect(bad.user).toBeNull();
    expect(bad.error).toContain('Wrong email or password');

    // Successful login updates JWT
    const ok = await authService.signIn('test@aurawav.app', 'password123');
    expect(ok.error).toBeNull();
    expect(mockStorage.getItem('aura_auth_token_v1')).toBe('jwt-login-token');

    // Reload + init() verifies token with /api/auth/me
    authService.__resetForTests();
    const verified = await authService.init();
    expect(verified?.id).toBe('u1');

    // Invalid token -> /api/auth/me 401 clears token & session
    authService.__resetForTests();
    mockStorage.setItem('aura_auth_token_v1', 'expired-token');
    const expired = await authService.init();
    expect(expired).toBeNull();
    expect(mockStorage.getItem('aura_auth_token_v1')).toBeNull();

    // Logout clears token
    mockStorage.setItem('aura_auth_token_v1', 'jwt-login-token');
    await authService.signOut();
    expect(mockStorage.getItem('aura_auth_token_v1')).toBeNull();
    expect(authService.getCurrentUser()).toBeNull();
  });
});
