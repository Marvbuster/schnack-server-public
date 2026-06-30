// In-memory fixed-window rate limiter for the single-process custom server.
// Wired at the raw HTTP layer in server.js to throttle brute-force / L7 floods.
// NOTE: state is per-process. If the app is ever scaled to >1 container, this must
// move to a shared store (Redis) — see tasks/active/sec-server-hardening.md (P1).

/**
 * Create a fixed-window rate limiter.
 * @param {{ windowMs: number, max: number, maxKeys?: number, now?: () => number }} opts
 * @returns {{ take: (key: string) => { allowed: boolean, remaining: number, retryAfterMs: number } }}
 */
export function createRateLimiter({ windowMs, max, maxKeys = 50_000, now = Date.now }) {
  /** @type {Map<string, { count: number, resetAt: number }>} */
  const buckets = new Map();
  let lastSweep = now();

  function sweep(t) {
    for (const [key, b] of buckets) {
      if (b.resetAt <= t) buckets.delete(key);
    }
    lastSweep = t;
  }

  function take(key) {
    const t = now();
    // Lazily evict expired buckets at most once per window.
    if (t - lastSweep >= windowMs) sweep(t);

    // Hard memory bound: never let the Map grow without limit (defense against a
    // key-cardinality flood). Sweep first, then evict oldest (insertion order).
    if (buckets.size >= maxKeys) {
      sweep(t);
      while (buckets.size >= maxKeys) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
    }

    let b = buckets.get(key);
    if (!b || b.resetAt <= t) {
      b = { count: 0, resetAt: t + windowMs };
      buckets.set(key, b);
    }
    b.count += 1;

    const allowed = b.count <= max;
    return {
      allowed,
      remaining: Math.max(0, max - b.count),
      retryAfterMs: allowed ? 0 : b.resetAt - t,
    };
  }

  return { take };
}

// Number of trusted reverse proxies in front of the app (Traefik = 1). The real
// client IP is the hops-th entry from the RIGHT of X-Forwarded-For; everything
// to its left is client-supplied and spoofable. Bump to 2 if Cloudflare is added.
const TRUSTED_PROXY_HOPS = (() => {
  const n = parseInt(process.env.TRUSTED_PROXY_HOPS || '1', 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
})();

/**
 * Extract the real client IP behind a reverse proxy that APPENDS to
 * X-Forwarded-For (Traefik/Coolify default). Returns the hops-th entry from the
 * right — the address the trusted proxy itself added. Leftmost entries are
 * attacker-controlled, so we must NOT trust split(',')[0] or X-Real-IP.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [hops] number of trusted proxies (default: env TRUSTED_PROXY_HOPS)
 * @returns {string}
 */
export function clientIp(req, hops = TRUSTED_PROXY_HOPS) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length > 0) {
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) {
      return parts[Math.max(0, parts.length - hops)];
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}
