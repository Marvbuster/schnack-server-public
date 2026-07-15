import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import jwt from 'jsonwebtoken';

/**
 * Unit tests for GET /api/calls/ice-servers (specs/video-calls.md §4.1).
 *
 * The route reads TURN_* from process.env at REQUEST time (not module load),
 * so we mutate env per test without vi.resetModules. Auth runs through the
 * real getAuthFromRequest (JWT_SECRET pinned by vitest.config); prisma is
 * mocked so the fire-and-forget client telemetry never touches a DB.
 */

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { update: vi.fn(() => Promise.resolve()) },
  },
}));

import { GET } from '@/app/api/calls/ice-servers/route';

const TEST_SECRET = 'test-secret-for-vitest-only'; // == vitest.config JWT_SECRET

function req(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost:3000/api/calls/ice-servers', { headers });
}

function authedReq(userId = 'user-42'): NextRequest {
  const token = jwt.sign({ userId, email: 'u@test.de' }, TEST_SECRET, { expiresIn: 3600 });
  return req({ Authorization: `Bearer ${token}` });
}

const ENV_KEYS = ['TURN_HOST', 'TURN_SECRET', 'TURN_TTL'] as const;
let envBackup: Record<string, string | undefined>;

beforeEach(() => {
  envBackup = {};
  for (const k of ENV_KEYS) {
    envBackup[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (envBackup[k] === undefined) delete process.env[k];
    else process.env[k] = envBackup[k];
  }
});

describe('GET /api/calls/ice-servers', () => {
  it('401 with exact body {"error":"Unauthorized"} without token', async () => {
    process.env.TURN_HOST = 'turn.example.test';
    process.env.TURN_SECRET = 'test-turn-secret';
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });

  it('401 for an invalid/foreign token', async () => {
    process.env.TURN_HOST = 'turn.example.test';
    process.env.TURN_SECRET = 'test-turn-secret';
    const foreign = jwt.sign({ userId: 'u', email: 'e' }, 'wrong-secret');
    const res = await GET(req({ Authorization: `Bearer ${foreign}` }));
    expect(res.status).toBe(401);
  });

  it('503 with exact German body when TURN is not configured (Self-Host ohne coturn)', async () => {
    const res = await GET(authedReq());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'Anrufe sind auf diesem Server nicht konfiguriert',
    });
  });

  it('503 when only TURN_HOST is set (secret missing)', async () => {
    process.env.TURN_HOST = 'turn.example.test';
    const res = await GET(authedReq());
    expect(res.status).toBe(503);
  });

  it('200 with {data:{iceServers,ttl}} envelope and per-user credentials', async () => {
    process.env.TURN_HOST = 'turn.example.test';
    process.env.TURN_SECRET = 'test-turn-secret';
    process.env.TURN_TTL = '600';

    const before = Math.floor(Date.now() / 1000);
    const res = await GET(authedReq('user-42'));
    const after = Math.floor(Date.now() / 1000);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.ttl).toBe(600);
    expect(body.data.iceServers).toHaveLength(2);
    expect(body.data.iceServers[0]).toEqual({ urls: ['stun:turn.example.test:3478'] });
    expect(body.data.iceServers[1].urls).toEqual([
      'turn:turn.example.test:3478?transport=udp',
      'turn:turn.example.test:3478?transport=tcp',
      'turns:turn.example.test:5349?transport=tcp',
    ]);

    // username = "<expiry>:<userId>" with expiry ≈ now + ttl (bound by call window)
    const [expiryStr, userId] = body.data.iceServers[1].username.split(':');
    expect(userId).toBe('user-42');
    const expiry = parseInt(expiryStr, 10);
    expect(expiry).toBeGreaterThanOrEqual(before + 600);
    expect(expiry).toBeLessThanOrEqual(after + 600);

    // credential is 28-char padded base64 (HMAC-SHA1 = 20 bytes)
    expect(body.data.iceServers[1].credential).toMatch(/^[A-Za-z0-9+/]{27}=$/);
  });

  it('never echoes TURN_SECRET anywhere in the response', async () => {
    process.env.TURN_HOST = 'turn.example.test';
    process.env.TURN_SECRET = 'super-geheimes-turn-secret';
    const res = await GET(authedReq());
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain('super-geheimes-turn-secret');
  });
});
