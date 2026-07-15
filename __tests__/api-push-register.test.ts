import { describe, it, expect, beforeEach, vi } from 'vitest';
import { authedRequest, makeRequest } from './helpers/request';

/**
 * PURE UNIT TESTS für `app/api/push/register` (POST).
 *
 * Exemplarischer Endpoint der i18n-Umstellung (Stage 1): Fehler-Responses laufen
 * über `apiError()` und tragen einen stabilen `code` (specs/api-error-codes.md,
 * specs/i18n.md §3.2/§4). Diese Tests asserten daher primär den **`code`** — das
 * ist der Client-Contract, robust gegen Textänderungen (Mutation-Score-Niveau) —
 * und prüfen den lokalisierten `error`-Fallback nur exemplarisch über `X-Locale`.
 *
 * `@/lib/prisma` ist gemockt; Auth ist das ECHTE Modul (Helper signiert gültige JWTs).
 */

const prismaMock = vi.hoisted(() => ({
  user: {
    update: vi.fn(),
  },
}));

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));

vi.spyOn(console, 'error').mockImplementation(() => {});

import { POST, DELETE } from '@/app/api/push/register/route';

const USER_ID = 'user-push-1';

describe('POST /api/push/register', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.user.update.mockResolvedValue({});
  });

  it('registriert Token + Platform (200), ohne locale → pushLocale null', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc', platform: 'ios' },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { pushToken: 'abc', pushPlatform: 'ios', pushLocale: null },
    });
  });

  it('speichert eine unterstützte Geräte-Locale (specs/i18n.md G8/E9)', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc', platform: 'android', locale: 'fr' },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { pushToken: 'abc', pushPlatform: 'android', pushLocale: 'fr' },
    });
  });

  it('ignoriert eine nicht unterstützte Locale (→ pushLocale null, Fallback DE)', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc', platform: 'ios', locale: 'es' },
    });
    await POST(req);
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { pushToken: 'abc', pushPlatform: 'ios', pushLocale: null },
    });
  });

  it('400 PUSH_INVALID_REQUEST wenn token/platform fehlen', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc' },
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('PUSH_INVALID_REQUEST');
  });

  it('400 PUSH_INVALID_PLATFORM bei ungültiger Platform', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc', platform: 'windows' },
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('PUSH_INVALID_PLATFORM');
  });

  it('401 AUTH_UNAUTHORIZED ohne gültigen Token', async () => {
    const req = makeRequest('/api/push/register', {
      method: 'POST',
      body: { token: 'abc', platform: 'ios' },
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('AUTH_UNAUTHORIZED');
  });

  it('lokalisiert den deprecated error-Fallback via X-Locale (Hybrid-Contract)', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc' },
      headers: { 'X-Locale': 'fr' },
    });
    const res = await POST(req);
    const body = await res.json();
    expect(body.code).toBe('PUSH_INVALID_REQUEST');
    expect(body.error).toBe('token et platform requis');
  });

  it('error-Fallback default = DE (Bestandsverhalten ohne Locale-Hinweis)', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc' },
    });
    const body = await (await POST(req)).json();
    expect(body.error).toBe('token und platform erforderlich');
  });

  // --- VoIP-Token (specs/video-calls.md §14.1) -------------------------------

  it('iOS + voipToken → speichert User.voipPushToken (Alert-Token-Verhalten unverändert)', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc', platform: 'ios', voipToken: 'deadbeef01' },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: {
        pushToken: 'abc',
        pushPlatform: 'ios',
        pushLocale: null,
        voipPushToken: 'deadbeef01',
      },
    });
  });

  it('voipToken ABWESEND → voipPushToken bleibt unangetastet (kein Key im update)', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc', platform: 'ios' },
    });
    await POST(req);
    const data = prismaMock.user.update.mock.calls[0][0].data;
    expect('voipPushToken' in data).toBe(false);
  });

  it('leerer voipToken → wird ignoriert (nicht wegwischen, kein Key im update)', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc', platform: 'ios', voipToken: '' },
    });
    await POST(req);
    const data = prismaMock.user.update.mock.calls[0][0].data;
    expect('voipPushToken' in data).toBe(false);
  });

  it('platform "android" → voipToken wird ignoriert (§14.1)', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc', platform: 'android', voipToken: 'deadbeef01' },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = prismaMock.user.update.mock.calls[0][0].data;
    expect('voipPushToken' in data).toBe(false);
    expect(data).toEqual({ pushToken: 'abc', pushPlatform: 'android', pushLocale: null });
  });

  it('nicht-string voipToken → ignoriert (defensiv)', async () => {
    const req = authedRequest('/api/push/register', USER_ID, {
      method: 'POST',
      body: { token: 'abc', platform: 'ios', voipToken: 42 },
    });
    await POST(req);
    const data = prismaMock.user.update.mock.calls[0][0].data;
    expect('voipPushToken' in data).toBe(false);
  });
});

describe('DELETE /api/push/register', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.user.update.mockResolvedValue({});
  });

  it('nullt pushToken, pushPlatform UND voipPushToken (§14.1)', async () => {
    const req = authedRequest('/api/push/register', USER_ID, { method: 'DELETE' });
    const res = await DELETE(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { pushToken: null, pushPlatform: null, voipPushToken: null },
    });
  });

  it('401 ohne gültigen Token', async () => {
    const req = makeRequest('/api/push/register', { method: 'DELETE' });
    const res = await DELETE(req);
    expect(res.status).toBe(401);
  });
});
