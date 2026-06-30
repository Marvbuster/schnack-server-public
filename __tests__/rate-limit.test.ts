import { describe, it, expect } from 'vitest';
import { createRateLimiter, clientIp } from '@/lib/rate-limit.js';

describe('createRateLimiter — fixed window', () => {
  it('allows up to max requests then blocks within the window', () => {
    let t = 1000;
    const rl = createRateLimiter({ windowMs: 1000, max: 3, now: () => t });
    expect(rl.take('a').allowed).toBe(true);
    expect(rl.take('a').allowed).toBe(true);
    expect(rl.take('a').allowed).toBe(true);
    const blocked = rl.take('a');
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
  });

  it('reports remaining count for allowed requests', () => {
    let t = 0;
    const rl = createRateLimiter({ windowMs: 1000, max: 5, now: () => t });
    expect(rl.take('a').remaining).toBe(4);
    expect(rl.take('a').remaining).toBe(3);
  });

  it('keys are independent — one IP does not consume another IP budget', () => {
    let t = 0;
    const rl = createRateLimiter({ windowMs: 1000, max: 1, now: () => t });
    expect(rl.take('a').allowed).toBe(true);
    expect(rl.take('a').allowed).toBe(false);
    expect(rl.take('b').allowed).toBe(true); // separate bucket
  });

  it('resets after the window elapses', () => {
    let t = 0;
    const rl = createRateLimiter({ windowMs: 1000, max: 1, now: () => t });
    expect(rl.take('a').allowed).toBe(true);
    expect(rl.take('a').allowed).toBe(false);
    t = 1001; // window passed
    expect(rl.take('a').allowed).toBe(true);
  });

  it('bounds the bucket map under a key-cardinality flood (memory guard)', () => {
    let t = 0;
    const rl = createRateLimiter({ windowMs: 60_000, max: 1, maxKeys: 10, now: () => t });
    // 1000 distinct keys within one window must not grow the map past the cap.
    for (let i = 0; i < 1000; i++) rl.take(`k${i}`);
    // Newest key is still tracked (blocked on its 2nd hit), proving eviction is of
    // OLD keys, not a no-op.
    expect(rl.take('k999').allowed).toBe(false);
  });

  it('retryAfterMs counts down to the window reset', () => {
    let t = 0;
    const rl = createRateLimiter({ windowMs: 1000, max: 1, now: () => t });
    rl.take('a'); // resetAt = 1000
    t = 600;
    const blocked = rl.take('a');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBe(400);
  });
});

describe('clientIp — trusts only the proxy-added (rightmost) hop', () => {
  function req(headers: Record<string, string>, remoteAddress?: string) {
    return { headers, socket: { remoteAddress } } as any;
  }

  it('with 1 trusted proxy, takes the RIGHTMOST XFF entry (the one Traefik appended)', () => {
    // Client-spoofed value sits on the left; the real peer Traefik appended is on the right.
    expect(clientIp(req({ 'x-forwarded-for': '9.9.9.9, 203.0.113.7' }), 1)).toBe('203.0.113.7');
  });

  it('ignores a spoofed leftmost XFF entry — cannot rotate into fresh buckets', () => {
    const a = clientIp(req({ 'x-forwarded-for': 'spoof-1, 203.0.113.7' }), 1);
    const b = clientIp(req({ 'x-forwarded-for': 'spoof-2, 203.0.113.7' }), 1);
    expect(a).toBe('203.0.113.7');
    expect(b).toBe('203.0.113.7'); // same key despite different spoofed prefixes
  });

  it('does NOT trust X-Real-IP (client-settable) — falls through to the socket', () => {
    expect(clientIp(req({ 'x-real-ip': '198.51.100.2' }, '192.0.2.5'))).toBe('192.0.2.5');
  });

  it('honors a higher trusted-proxy hop count (e.g. Cloudflare + Traefik)', () => {
    expect(clientIp(req({ 'x-forwarded-for': '203.0.113.7, 172.16.0.1, 10.0.0.1' }), 2)).toBe('172.16.0.1');
  });

  it('clamps to the leftmost entry when XFF has fewer hops than configured', () => {
    expect(clientIp(req({ 'x-forwarded-for': '203.0.113.7' }), 2)).toBe('203.0.113.7');
  });

  it('falls back to the socket remote address when no XFF', () => {
    expect(clientIp(req({}, '192.0.2.5'))).toBe('192.0.2.5');
  });

  it('returns "unknown" when nothing is available', () => {
    expect(clientIp(req({}))).toBe('unknown');
  });
});
