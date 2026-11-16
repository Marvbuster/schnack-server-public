import { describe, it, expect, beforeAll } from 'vitest';
// Live-Suite gegen den Dev-Server (:3003). Ohne Server übersprungen, wie die e2e-Suites.
import { describeE2E } from './e2e/engine/server';
import { createUserViaInvite } from './helpers/invite';

// Integration tests — require running server: docker-compose up -d && npm run dev

const BASE_URL = 'http://localhost:3003';
const TEST_EMAIL = `test-${Date.now()}@test.de`;
const TEST_PASSWORD = 'Test1234';
const TEST_NAME = 'Test User';

let authToken = '';
let refreshToken = '';
let userId = '';

async function api(path: string, options?: RequestInit) {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { 'Content-Type': 'application/json', ...options?.headers },
    ...options,
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function authedApi(path: string, options?: RequestInit) {
  return api(path, {
    ...options,
    headers: {
      Authorization: `Bearer ${authToken}`,
      ...options?.headers,
    },
  });
}

describeE2E('Auth API', () => {
  // Registrierung ist invite-only: /api/auth/register ist dauerhaft deaktiviert (403).
  // Der Account, den die login/me/refresh/logout-Tests unten nutzen, wird über den
  // Invite-Flow (createUserViaInvite) angelegt — dem EINZIGEN Registrierungsweg.
  beforeAll(async () => {
    const created = await createUserViaInvite(BASE_URL, {
      email: TEST_EMAIL,
      password: TEST_PASSWORD,
      name: TEST_NAME,
    });
    authToken = created.token;
    refreshToken = created.refreshToken;
    userId = created.user.id;
  });

  it('POST /api/auth/register — is disabled (403 INVITE_ONLY): no user, no token', async () => {
    const { status, data } = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: `reg-${Date.now()}@test.de`, password: TEST_PASSWORD, name: TEST_NAME }),
    });

    expect(status).toBe(403);
    expect(data.code).toBe('INVITE_ONLY');
    expect(data.error).toBe('Registrierung nur per Einladung');
    // Nichts wurde angelegt: kein Token, kein User im Body.
    expect(data.data).toBeUndefined();
    expect(data.token).toBeUndefined();
    expect(data.refreshToken).toBeUndefined();
  });

  it('POST /api/auth/register — 403 BEFORE any validation (missing/invalid input still 403)', async () => {
    // Auf dem alten offenen Endpunkt wären das 400er — der Invite-Gate greift davor.
    const missing = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'x' }),
    });
    expect(missing.status).toBe(403);
    expect(missing.data.code).toBe('INVITE_ONLY');

    const invalid = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'not-an-email', password: 'weak', name: '' }),
    });
    expect(invalid.status).toBe(403);
    expect(invalid.data.code).toBe('INVITE_ONLY');

    // Selbst eine bereits registrierte E-Mail führt nicht mehr zu 409, sondern 403.
    const dupe = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: TEST_EMAIL, password: TEST_PASSWORD, name: 'Dupe' }),
    });
    expect(dupe.status).toBe(403);
    expect(dupe.data.code).toBe('INVITE_ONLY');
  });

  it('POST /api/auth/login — authenticates', async () => {
    const { status, data } = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: TEST_EMAIL, password: TEST_PASSWORD }),
    });

    expect(status).toBe(200);
    expect(data.data.token).toBeTruthy();

    authToken = data.data.token;
    refreshToken = data.data.refreshToken;
  });

  it('POST /api/auth/login — rejects wrong password', async () => {
    const { status, data } = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: TEST_EMAIL, password: 'WrongPass1' }),
    });
    expect(status).toBe(401);
    // Generic message — must not reveal whether the email exists
    expect(data.error).toBe('Ungültige Anmeldedaten');
  });

  it('POST /api/auth/login — rejects unknown email with same generic 401', async () => {
    const { status, data } = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: `nobody-${Date.now()}@test.de`, password: TEST_PASSWORD }),
    });
    expect(status).toBe(401);
    // Identical message to wrong-password → no user enumeration oracle
    expect(data.error).toBe('Ungültige Anmeldedaten');
  });

  it('POST /api/auth/login — rejects missing fields with 400', async () => {
    const { status } = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: TEST_EMAIL }),
    });
    expect(status).toBe(400);
  });

  it('GET /api/auth/me — returns user', async () => {
    const { status, data } = await authedApi('/api/auth/me');
    expect(status).toBe(200);
    expect(data.data.id).toBe(userId);
    expect(data.data.email).toBe(TEST_EMAIL);
  });

  it('GET /api/auth/me — rejects without token', async () => {
    const { status } = await api('/api/auth/me');
    expect(status).toBe(401);
  });

  it('POST /api/auth/refresh — rotates tokens', async () => {
    const { status, data } = await api('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
    });

    expect(status).toBe(200);
    expect(data.data.token).toBeTruthy();
    expect(data.data.refreshToken).toBeTruthy();
    // New refresh token must differ from old one
    expect(data.data.refreshToken).not.toBe(refreshToken);

    authToken = data.data.token;
    refreshToken = data.data.refreshToken;
  });

  it('POST /api/auth/refresh — rejects missing token with 400', async () => {
    const { status } = await api('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(status).toBe(400);
  });

  it('POST /api/auth/refresh — rejects unknown token with 401', async () => {
    const { status, data } = await api('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: 'not-a-real-token-00000000' }),
    });
    expect(status).toBe(401);
    expect(data.error).toContain('Refresh Token');
  });

  it('POST /api/auth/refresh — old token is revoked after rotation (no reuse)', async () => {
    // Fresh user so we control the token lifecycle in isolation (via invite flow).
    const email = `rot-${Date.now()}@test.de`;
    const reg = await createUserViaInvite(BASE_URL, { email, password: TEST_PASSWORD, name: 'Rot' });
    const original = reg.refreshToken;

    // First rotation succeeds
    const first = await api('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: original }),
    });
    expect(first.status).toBe(200);
    expect(first.data.data.refreshToken).not.toBe(original);

    // Reusing the now-revoked original token must fail
    const replay = await api('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: original }),
    });
    expect(replay.status).toBe(401);

    // The freshly issued token still works (rotation chain intact)
    const second = await api('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: first.data.data.refreshToken }),
    });
    expect(second.status).toBe(200);
  });

  it('GET /api/auth/me — rejects malformed Authorization header', async () => {
    const { status } = await api('/api/auth/me', {
      headers: { Authorization: 'Bearer garbage.token.value' },
    });
    expect(status).toBe(401);
  });

  it('POST /api/auth/logout — rejects without token', async () => {
    const { status } = await api('/api/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
    });
    expect(status).toBe(401);
  });

  it('POST /api/auth/logout — succeeds', async () => {
    const { status, data } = await authedApi('/api/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
    });
    expect(status).toBe(200);
    expect(data.data.success).toBe(true);
  });
});

describeE2E('Keys API', () => {
  beforeAll(async () => {
    const { data } = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: TEST_EMAIL, password: TEST_PASSWORD }),
    });
    authToken = data.data.token;
    refreshToken = data.data.refreshToken;
  });

  it('POST /api/keys/bundle — uploads keys (X3DH: identitySigningKey + typed OTKs)', async () => {
    const { status, data } = await authedApi('/api/keys/bundle', {
      method: 'POST',
      body: JSON.stringify({
        identityKey: 'base64-identity-key',
        identitySigningKey: 'base64-ed25519-signing-key',
        signedPreKey: 'base64-signed-prekey',
        signedPreKeyId: 1,
        signedPreKeySig: 'base64-signature',
        oneTimePreKeys: [
          { keyId: 1, publicKey: 'otk-1' },
          { keyId: 2, publicKey: 'otk-2' },
          { keyId: 3, publicKey: 'otk-3' },
        ],
      }),
    });

    expect(status).toBe(200);
    expect(data.data.oneTimePreKeysStored).toBe(3);
  });

  it('GET /api/keys/count — returns available count', async () => {
    const { status, data } = await authedApi('/api/keys/count');
    expect(status).toBe(200);
    expect(data.data.count).toBe(3);
  });

  it('GET /api/keys/bundle/:userId — returns identitySigningKey and does NOT consume an OTK (C6)', async () => {
    const { status, data } = await authedApi(`/api/keys/bundle/${userId}`);
    expect(status).toBe(200);
    expect(data.data.identityKey).toBe('base64-identity-key');
    expect(data.data.identitySigningKey).toBe('base64-ed25519-signing-key');
    // No OTK field on a plain lookup anymore.
    expect(data.data.oneTimePreKey).toBeUndefined();
  });

  it('GET /api/keys/count — UNCHANGED after a plain bundle fetch (no consume)', async () => {
    const { data } = await authedApi('/api/keys/count');
    expect(data.data.count).toBe(3);
  });

  it('POST /api/keys/bundle/:userId/claim — consumes exactly one OTK (FIFO)', async () => {
    const { status, data } = await authedApi(`/api/keys/bundle/${userId}/claim`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(status).toBe(200);
    expect(data.data.identitySigningKey).toBe('base64-ed25519-signing-key');
    expect(data.data.oneTimePreKey).toBeTruthy();
    expect(data.data.oneTimePreKey.keyId).toBe(1); // FIFO: oldest first
  });

  it('GET /api/keys/count — decremented after claim', async () => {
    const { data } = await authedApi('/api/keys/count');
    expect(data.data.count).toBe(2);
  });

  it('POST /api/keys/replenish — adds more', async () => {
    const { status, data } = await authedApi('/api/keys/replenish', {
      method: 'POST',
      body: JSON.stringify({
        oneTimePreKeys: [
          { keyId: 10, publicKey: 'otk-10' },
          { keyId: 11, publicKey: 'otk-11' },
        ],
      }),
    });
    expect(status).toBe(200);
    expect(data.data.stored).toBe(2);
  });
});
