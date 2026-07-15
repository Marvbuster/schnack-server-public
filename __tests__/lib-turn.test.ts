import { describe, it, expect } from 'vitest';
import { createHmac } from 'crypto';
import {
  readTurnEnv,
  computeTurnCredentials,
  buildIceServersResponse,
  type TurnConfig,
} from '@/lib/turn';

/**
 * Unit tests for the TURN credential logic behind GET /api/calls/ice-servers
 * (specs/video-calls.md §4.2 — coturn `use-auth-secret`):
 *
 *   username   = "<expiryUnixTs>:<userId>"
 *   credential = base64( HMAC-SHA1( key=TURN_SECRET, message=username ) )
 *
 * Pure logic — no env leakage (readTurnEnv takes an env object), no network,
 * no DB. Includes PINNED literal vectors so a silent change of hash algo,
 * key/message order or encoding fails loudly.
 */

const CFG: TurnConfig = { host: 'turn.example.test', secret: 'test-turn-secret', ttl: 3600 };
// Fixed clock: 1_700_000_000_000 ms → expiry = 1_700_000_000 + 3600 = 1_700_003_600.
const NOW_MS = 1_700_000_000_000;

describe('computeTurnCredentials (§4.2 normativ)', () => {
  it('builds username as "<expiryUnixTs>:<userId>" (expiry = floor(now/1000)+ttl)', () => {
    const { username } = computeTurnCredentials('user-1', CFG, NOW_MS);
    expect(username).toBe('1700003600:user-1');
  });

  it('floors sub-second timestamps (no rounding up)', () => {
    const { username } = computeTurnCredentials('user-1', CFG, NOW_MS + 999);
    expect(username).toBe('1700003600:user-1');
  });

  it('matches the PINNED HMAC-SHA1/base64 vector', () => {
    const { credential } = computeTurnCredentials('user-1', CFG, NOW_MS);
    // Pinned: base64(HMAC-SHA1(key='test-turn-secret', msg='1700003600:user-1'))
    expect(credential).toBe('wxjkFQq3VjzZdqU0Oj3TkUAwWdw=');
  });

  it('matches a second pinned vector (different secret/user/ttl)', () => {
    const cfg: TurnConfig = { host: 'x', secret: 'another-secret', ttl: 600 };
    // now 1893456189s → expiry 1893456789
    const { username, credential } = computeTurnCredentials(
      '0b3f8a2e-1111-4222-8333-444455556666',
      cfg,
      1_893_456_189_000,
    );
    expect(username).toBe('1893456789:0b3f8a2e-1111-4222-8333-444455556666');
    expect(credential).toBe('mOCh0KedWqQxXG+YmtQl4chFLYs=');
  });

  it('is standard base64 WITH padding and independently recomputable', () => {
    const { username, credential } = computeTurnCredentials('abc', CFG, NOW_MS);
    const expected = createHmac('sha1', CFG.secret).update(username).digest('base64');
    expect(credential).toBe(expected);
    // HMAC-SHA1 = 20 bytes → 28 base64 chars ending in '='.
    expect(credential).toHaveLength(28);
    expect(credential.endsWith('=')).toBe(true);
  });

  it('expiry moves with ttl (credential lifetime)', () => {
    const short = computeTurnCredentials('u', { ...CFG, ttl: 60 }, NOW_MS);
    const long = computeTurnCredentials('u', { ...CFG, ttl: 7200 }, NOW_MS);
    expect(short.username).toBe('1700000060:u');
    expect(long.username).toBe('1700007200:u');
    expect(short.credential).not.toBe(long.credential);
  });
});

describe('readTurnEnv', () => {
  it('returns null when TURN_SECRET is missing (feature off → 503)', () => {
    expect(readTurnEnv({ TURN_HOST: 'turn.example.test' })).toBeNull();
  });

  it('returns null when TURN_HOST is missing', () => {
    expect(readTurnEnv({ TURN_SECRET: 's3cret' })).toBeNull();
  });

  it('returns null for empty-string values (unset-like)', () => {
    expect(
      readTurnEnv({ TURN_HOST: '', TURN_SECRET: 's' }),
    ).toBeNull();
  });

  it('defaults ttl to 3600 when TURN_TTL is unset', () => {
    const cfg = readTurnEnv({
      TURN_HOST: 'turn.example.test',
      TURN_SECRET: 's3cret',
    });
    expect(cfg).toEqual({ host: 'turn.example.test', secret: 's3cret', ttl: 3600 });
  });

  it('parses a custom TURN_TTL', () => {
    const cfg = readTurnEnv({
      TURN_HOST: 'h',
      TURN_SECRET: 's',
      TURN_TTL: '600',
    });
    expect(cfg?.ttl).toBe(600);
  });

  it('falls back to 3600 on garbage/negative/zero TTL (never NaN)', () => {
    for (const bad of ['abc', '-5', '0', '']) {
      const cfg = readTurnEnv({
        TURN_HOST: 'h',
        TURN_SECRET: 's',
        TURN_TTL: bad,
      });
      expect(cfg?.ttl).toBe(3600);
    }
  });
});

describe('buildIceServersResponse (§4.1 contract shape)', () => {
  const res = buildIceServersResponse('user-1', CFG, NOW_MS);

  it('has exactly [STUN without creds, TURN/TURNS with creds]', () => {
    expect(res.iceServers).toHaveLength(2);
    expect(res.iceServers[0]).toEqual({ urls: ['stun:turn.example.test:3478'] });
    expect(res.iceServers[0]).not.toHaveProperty('username');
    expect(res.iceServers[0]).not.toHaveProperty('credential');
  });

  it('TURN entry lists udp+tcp on 3478 and TURNS on 5349 (v1, exact order)', () => {
    expect(res.iceServers[1].urls).toEqual([
      'turn:turn.example.test:3478?transport=udp',
      'turn:turn.example.test:3478?transport=tcp',
      'turns:turn.example.test:5349?transport=tcp',
    ]);
  });

  it('TURN entry carries the short-lived HMAC credentials', () => {
    expect(res.iceServers[1].username).toBe('1700003600:user-1');
    expect(res.iceServers[1].credential).toBe('wxjkFQq3VjzZdqU0Oj3TkUAwWdw=');
  });

  it('exposes ttl for the client (fetch fresh before every call)', () => {
    expect(res.ttl).toBe(3600);
  });
});
