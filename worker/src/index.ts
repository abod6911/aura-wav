import { generateSaltHex, hashPassword, signJwt, verifyJwt, verifyPassword } from './crypto';
import type { Env, PublicUser, UserRow } from './env';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://abod6911.github.io',
  'https://localhost',
  'capacitor://localhost',
];

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 6;

function isLocalhostOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

function resolveCorsOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return null;

  const configured = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((item) => item.trim().replace(/\/$/, ''))
    .filter(Boolean);
  const allowedSet = new Set([...DEFAULT_ALLOWED_ORIGINS, ...configured]);

  const normalized = origin.replace(/\/$/, '');
  if (allowedSet.has('*')) return '*';
  if (allowedSet.has(normalized) || isLocalhostOrigin(normalized)) {
    return origin;
  }
  return null;
}

function buildCorsHeaders(request: Request, env: Env): Headers {
  const headers = new Headers();
  const allowedOrigin = resolveCorsOrigin(request, env);
  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin);
    headers.set('Vary', 'Origin');
  }
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  headers.set('Access-Control-Max-Age', '86400');
  return headers;
}

function jsonResponse(request: Request, env: Env, body: unknown, status = 200): Response {
  const headers = buildCorsHeaders(request, env);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers });
}

function logEvent(level: 'info' | 'warn' | 'error', event: string, data: Record<string, unknown> = {}): void {
  const payload = JSON.stringify({ level, event, ts: new Date().toISOString(), ...data });
  if (level === 'error') {
    console.error(payload);
  } else if (level === 'warn') {
    console.warn(payload);
  } else {
    console.log(payload);
  }
}

function toPublicUser(row: Pick<UserRow, 'id' | 'email' | 'name'>): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name?.trim() || row.email.split('@')[0] || 'User',
  };
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = await request.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return data as Record<string, unknown>;
  } catch {
    return null;
  }
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(msg);
}

async function handleRegister(request: Request, env: Env): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse(request, env, { error: 'Invalid JSON request body' }, 400);
  }

  const rawEmail = typeof body.email === 'string' ? body.email : '';
  const email = rawEmail.trim().toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  const rawName = typeof body.name === 'string' ? body.name.trim() : '';
  const name = rawName.slice(0, 80) || email.split('@')[0] || 'User';

  if (!email || !EMAIL_REGEX.test(email)) {
    return jsonResponse(request, env, { error: 'Please enter a valid email address' }, 400);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return jsonResponse(request, env, { error: 'Password must be at least 6 characters long' }, 400);
  }

  const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ? LIMIT 1')
    .bind(email)
    .first<{ id: string }>();
  if (existing) {
    return jsonResponse(request, env, { error: 'Email already registered' }, 409);
  }

  const id = crypto.randomUUID();
  const salt = generateSaltHex();
  const passwordHash = await hashPassword(password, salt);

  try {
    await env.DB.prepare(
      'INSERT INTO users (id, email, name, password_hash, salt) VALUES (?, ?, ?, ?, ?)'
    )
      .bind(id, email, name, passwordHash, salt)
      .run();
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return jsonResponse(request, env, { error: 'Email already registered' }, 409);
    }
    throw err;
  }

  const user: PublicUser = { id, email, name };
  const token = await signJwt({ sub: user.id, email: user.email, name: user.name }, env.JWT_SECRET);
  logEvent('info', 'auth.register.success', { userId: user.id });

  return jsonResponse(request, env, { token, user }, 201);
}

async function handleLogin(request: Request, env: Env): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse(request, env, { error: 'Invalid JSON request body' }, 400);
  }

  const rawEmail = typeof body.email === 'string' ? body.email : '';
  const email = rawEmail.trim().toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';

  if (!email || !password) {
    return jsonResponse(request, env, { error: 'Wrong email or password' }, 401);
  }

  const row = await env.DB.prepare(
    'SELECT id, email, name, password_hash, salt, created_at FROM users WHERE email = ? LIMIT 1'
  )
    .bind(email)
    .first<UserRow>();

  if (!row) {
    return jsonResponse(request, env, { error: 'Wrong email or password' }, 401);
  }

  const valid = await verifyPassword(password, row.salt, row.password_hash);
  if (!valid) {
    logEvent('warn', 'auth.login.invalid_password', { userId: row.id });
    return jsonResponse(request, env, { error: 'Wrong email or password' }, 401);
  }

  const user = toPublicUser(row);
  const token = await signJwt({ sub: user.id, email: user.email, name: user.name }, env.JWT_SECRET);
  logEvent('info', 'auth.login.success', { userId: user.id });

  return jsonResponse(request, env, { token, user }, 200);
}

async function handleMe(request: Request, env: Env): Promise<Response> {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();

  if (!token) {
    return jsonResponse(request, env, { error: 'Invalid or expired session' }, 401);
  }

  const payload = await verifyJwt(token, env.JWT_SECRET);
  if (!payload) {
    return jsonResponse(request, env, { error: 'Invalid or expired session' }, 401);
  }

  const row = await env.DB.prepare(
    'SELECT id, email, name, created_at FROM users WHERE id = ? LIMIT 1'
  )
    .bind(payload.sub)
    .first<Pick<UserRow, 'id' | 'email' | 'name' | 'created_at'>>();

  if (!row) {
    return jsonResponse(request, env, { error: 'Invalid or expired session' }, 401);
  }

  return jsonResponse(request, env, { user: toPublicUser(row) }, 200);
}

function handleLogout(request: Request, env: Env): Response {
  return jsonResponse(request, env, { success: true }, 200);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(request, env),
      });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'GET' && path === '/api/health') {
      return jsonResponse(request, env, { ok: true }, 200);
    }

    if (request.method === 'POST' && path === '/api/auth/logout') {
      return handleLogout(request, env);
    }

    const isAuthRoute =
      (request.method === 'POST' && path === '/api/auth/register') ||
      (request.method === 'POST' && path === '/api/auth/login') ||
      (request.method === 'GET' && path === '/api/auth/me');

    if (isAuthRoute) {
      if (!env.JWT_SECRET || !env.JWT_SECRET.trim()) {
        logEvent('error', 'auth.config.missing_jwt_secret');
        return jsonResponse(request, env, { error: 'Server authentication is not configured' }, 500);
      }

      try {
        if (path === '/api/auth/register') return await handleRegister(request, env);
        if (path === '/api/auth/login') return await handleLogin(request, env);
        return await handleMe(request, env);
      } catch (err) {
        logEvent('error', 'auth.unhandled_error', {
          path,
          message: err instanceof Error ? err.message : String(err),
        });
        return jsonResponse(request, env, { error: 'Internal server error' }, 500);
      }
    }

    return jsonResponse(request, env, { error: 'Not found' }, 404);
  },
};
