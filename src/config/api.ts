/**
 * Centralized API configuration for AURA.WAV backend services (Cloudflare Workers + D1).
 * Set VITE_API_URL in your .env file after deploying the Worker in /worker.
 */
const DEFAULT_WORKER_API_URL = 'https://aura-wav-auth.alqasr-royal-hotel.workers.dev';

function normalizeBaseUrl(raw: string | undefined): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_WORKER_API_URL;
}

const envApiUrl =
  typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env.VITE_API_URL as string | undefined)
    : undefined;

export const API_BASE_URL = normalizeBaseUrl(envApiUrl);

export const AUTH_ENDPOINTS = {
  register: `${API_BASE_URL}/api/auth/register`,
  login: `${API_BASE_URL}/api/auth/login`,
  me: `${API_BASE_URL}/api/auth/me`,
  logout: `${API_BASE_URL}/api/auth/logout`,
} as const;

export function isWorkerAuthConfigured(): boolean {
  return Boolean(API_BASE_URL && !API_BASE_URL.includes('YOUR-SUBDOMAIN'));
}
