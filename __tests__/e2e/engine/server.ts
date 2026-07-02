/**
 * Layer-2 Engine — Server base URL + health-ping skip guard.
 *
 * The suite drives the REAL running dev server (Next.js + Socket.io + dev Postgres).
 * Default base URL is http://localhost:3003 (override with env SCHNACK_E2E_URL).
 *
 * GRACEFUL SKIP: SERVER_UP is resolved ONCE at module load via a short-timeout ping
 * to GET /api/health. Scenario files gate their describe blocks with
 * `describeE2E` (= describe when up, describe.skip when down) so the normal unit
 * suite stays green without a server running. No token is ever signed locally —
 * every actor mints its JWT through POST /api/auth/register (sidesteps the
 * JWT_SECRET <32-char mismatch).
 */
import { describe } from 'vitest';

export const BASE_URL = (process.env.SCHNACK_E2E_URL || 'http://localhost:3003').replace(/\/$/, '');

const HEALTH_TIMEOUT_MS = 2000;

/** Fresh health ping — true if GET /api/health answers 2xx within the timeout. */
export async function isServerUp(): Promise<boolean> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}/api/health`, { signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/** Resolved once at import time. Scenario files use this to gate describe blocks. */
export const SERVER_UP: boolean = await isServerUp();

/** describe when the server is reachable, describe.skip otherwise. */
export const describeE2E: typeof describe.skip = SERVER_UP ? describe : describe.skip;

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: unknown,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiOptions {
  method?: string;
  token?: string;
  body?: unknown; // JSON-serialized unless it is a FormData (multipart)
  headers?: Record<string, string>;
  /** If true, return the parsed envelope as-is even on non-2xx (no throw). */
  allowError?: boolean;
}

/**
 * Thin fetch wrapper for the Schnack REST API.
 *   - Prefixes BASE_URL, attaches `Authorization: Bearer <token>`.
 *   - Serializes JSON bodies (FormData passed through untouched for multipart).
 *   - Unwraps `{ data }` and throws ApiError on `{ error }` / non-2xx (unless allowError).
 */
export async function api<T = any>(path: string, opts: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;

  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) {
    body = opts.body; // browser/undici sets the multipart boundary
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  // 429-Resilienz: die volle E2E-Suite registriert mehr Accounts, als der Auth-Limiter
  // (10/min/IP) erlaubt. Statt im beforeAll abzubrechen, das Rate-Limit-Fenster aussitzen
  // und erneut versuchen — so läuft die ganze Suite am Stück gegen einen Live-Server.
  const MAX_429_RETRIES = 12;
  const RETRY_WAIT_MS = 6000;
  let res = await fetch(`${BASE_URL}${path}`, { method: opts.method || 'GET', headers, body });
  for (let attempt = 0; res.status === 429 && !opts.allowError && attempt < MAX_429_RETRIES; attempt++) {
    const ra = Number(res.headers.get('retry-after'));
    const waitMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : RETRY_WAIT_MS;
    await new Promise((r) => setTimeout(r, waitMs));
    res = await fetch(`${BASE_URL}${path}`, { method: opts.method || 'GET', headers, body });
  }

  let parsed: any = null;
  const text = await res.text();
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok && !opts.allowError) {
    const msg = parsed?.error || `HTTP ${res.status} on ${opts.method || 'GET'} ${path}`;
    throw new ApiError(res.status, parsed, msg);
  }

  // Most endpoints answer { data: ... }; expose `data` directly, fall back to raw.
  if (opts.allowError) return { status: res.status, ...(parsed ?? {}) } as T;
  return (parsed && 'data' in parsed ? parsed.data : parsed) as T;
}
