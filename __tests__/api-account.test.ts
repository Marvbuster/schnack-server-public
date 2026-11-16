import { describe, it, expect, beforeAll } from 'vitest';
// Live-Suite gegen den Dev-Server (:3003). Ohne Server übersprungen, wie die e2e-Suites.
import { describeE2E } from './e2e/engine/server';
import { createUserViaInvite } from './helpers/invite';

// Integration tests — require running server: docker-compose up -d && npm run dev
// Accounts entstehen über den Invite-Flow (register ist invite-only, 403).

const BASE_URL = 'http://localhost:3003';
const STAMP = Date.now();
const TEST_EMAIL = `acct-${STAMP}@test.de`;
const NEW_EMAIL = `acct-new-${STAMP}@test.de`;
const TEST_PASSWORD = 'Test1234';
const NEW_PASSWORD = 'Test5678';
const TEST_NAME = 'Account Test';

let authToken = '';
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

// Token-Widerruf (Audit #16): E-Mail-/Passwort-Change bumpt `tokenVersion` → der bisherige
// Access-Token ist danach REVOKED (das ist das Feature). Für Folge-Tests neu einloggen.
async function reauth(email: string, password: string): Promise<string> {
  const { status, data } = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  if (status !== 200 || !data?.data?.token) {
    throw new Error(`reauth failed: ${status} ${JSON.stringify(data)}`);
  }
  return data.data.token;
}

describeE2E('Account Email & Password API', () => {
  beforeAll(async () => {
    const created = await createUserViaInvite(BASE_URL, {
      email: TEST_EMAIL,
      password: TEST_PASSWORD,
      name: TEST_NAME,
    });
    authToken = created.token;
    userId = created.user.id;
  });

  // PATCH /api/users/me/email

  it('PATCH /api/users/me/email — rejects invalid email', async () => {
    const { status, data } = await authedApi('/api/users/me/email', {
      method: 'PATCH',
      body: JSON.stringify({ newEmail: 'nope', currentPassword: TEST_PASSWORD }),
    });
    expect(status).toBe(400);
    expect(data.code).toBe('ACCOUNT_EMAIL_INVALID');
  });

  it('PATCH /api/users/me/email — rejects wrong current password', async () => {
    const { status, data } = await authedApi('/api/users/me/email', {
      method: 'PATCH',
      body: JSON.stringify({ newEmail: NEW_EMAIL, currentPassword: 'WrongPass1' }),
    });
    expect(status).toBe(401);
    expect(data.code).toBe('ACCOUNT_CURRENT_PASSWORD_WRONG');
  });

  it('PATCH /api/users/me/email — rejects same email', async () => {
    const { status, data } = await authedApi('/api/users/me/email', {
      method: 'PATCH',
      body: JSON.stringify({ newEmail: TEST_EMAIL, currentPassword: TEST_PASSWORD }),
    });
    expect(status).toBe(400);
    expect(data.code).toBe('ACCOUNT_EMAIL_UNCHANGED');
  });

  it('PATCH /api/users/me/email — rejects without token', async () => {
    const { status } = await api('/api/users/me/email', {
      method: 'PATCH',
      body: JSON.stringify({ newEmail: NEW_EMAIL, currentPassword: TEST_PASSWORD }),
    });
    expect(status).toBe(401);
  });

  it('PATCH /api/users/me/email — rejects garbage token', async () => {
    const { status } = await api('/api/users/me/email', {
      method: 'PATCH',
      headers: { Authorization: 'Bearer not.a.valid.jwt' },
      body: JSON.stringify({ newEmail: NEW_EMAIL, currentPassword: TEST_PASSWORD }),
    });
    expect(status).toBe(401);
  });

  it('PATCH /api/users/me/email — rejects missing newEmail field', async () => {
    // newEmail undefined → typeof !== 'string' → 400 before any DB/password work
    const { status, data } = await authedApi('/api/users/me/email', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword: TEST_PASSWORD }),
    });
    expect(status).toBe(400);
    expect(data.code).toBe('ACCOUNT_EMAIL_INVALID');
  });

  it('PATCH /api/users/me/email — email validation runs before password check', async () => {
    // Invalid email + wrong password must still yield the 400 email error,
    // proving validation order (no password comparison reached).
    const { status, data } = await authedApi('/api/users/me/email', {
      method: 'PATCH',
      body: JSON.stringify({ newEmail: 'still-bad', currentPassword: 'WrongPass1' }),
    });
    expect(status).toBe(400);
    expect(data.code).toBe('ACCOUNT_EMAIL_INVALID');
  });

  it('PATCH /api/users/me/email — changes email', async () => {
    const { status, data } = await authedApi('/api/users/me/email', {
      method: 'PATCH',
      body: JSON.stringify({ newEmail: NEW_EMAIL, currentPassword: TEST_PASSWORD }),
    });
    expect(status).toBe(200);
    expect(data.data.id).toBe(userId);
    expect(data.data.email).toBe(NEW_EMAIL);
    expect(data.data.name).toBe(TEST_NAME);
    // UserResponse select — no password leak
    expect(data.data.password).toBeUndefined();
    // E-Mail-Change hat tokenVersion gebumpt → alter Token revoked; für die Folge-Tests
    // (die weiter authedApi nutzen) mit der neuen E-Mail neu einloggen (Passwort noch alt).
    authToken = await reauth(NEW_EMAIL, TEST_PASSWORD);
  });

  it('PATCH /api/users/me/email — rejects already-registered email', async () => {
    const other = `acct-other-${STAMP}@test.de`;
    await createUserViaInvite(BASE_URL, { email: other, password: TEST_PASSWORD, name: 'Other' });
    const { status, data } = await authedApi('/api/users/me/email', {
      method: 'PATCH',
      body: JSON.stringify({ newEmail: other, currentPassword: TEST_PASSWORD }),
    });
    expect(status).toBe(409);
    expect(data.code).toBe('ACCOUNT_EMAIL_TAKEN');
  });

  // PATCH /api/users/me/password

  it('PATCH /api/users/me/password — rejects without token', async () => {
    const { status } = await api('/api/users/me/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD }),
    });
    expect(status).toBe(401);
  });

  it('PATCH /api/users/me/password — rejects garbage token', async () => {
    const { status } = await api('/api/users/me/password', {
      method: 'PATCH',
      headers: { Authorization: 'Bearer not.a.valid.jwt' },
      body: JSON.stringify({ currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD }),
    });
    expect(status).toBe(401);
  });

  it('PATCH /api/users/me/password — rejects wrong current password', async () => {
    const { status, data } = await authedApi('/api/users/me/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword: 'WrongPass1', newPassword: NEW_PASSWORD }),
    });
    expect(status).toBe(401);
    expect(data.code).toBe('ACCOUNT_CURRENT_PASSWORD_WRONG');
  });

  it('PATCH /api/users/me/password — rejects weak new password', async () => {
    const { status } = await authedApi('/api/users/me/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword: TEST_PASSWORD, newPassword: 'weak' }),
    });
    expect(status).toBe(400);
  });

  it('PATCH /api/users/me/password — rejects password without uppercase', async () => {
    const { status, data } = await authedApi('/api/users/me/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword: TEST_PASSWORD, newPassword: 'lowercase1' }),
    });
    expect(status).toBe(400);
    expect(data.error).toBe('Passwort braucht mindestens einen Großbuchstaben');
  });

  it('PATCH /api/users/me/password — rejects password without digit', async () => {
    const { status, data } = await authedApi('/api/users/me/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword: TEST_PASSWORD, newPassword: 'NoDigitsHere' }),
    });
    expect(status).toBe(400);
    expect(data.error).toBe('Passwort braucht mindestens eine Zahl');
  });

  it('PATCH /api/users/me/password — rejects too-short password', async () => {
    const { status, data } = await authedApi('/api/users/me/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword: TEST_PASSWORD, newPassword: 'Ab1' }),
    });
    expect(status).toBe(400);
    expect(data.error).toBe('Passwort muss mindestens 8 Zeichen lang sein');
  });

  it('PATCH /api/users/me/password — rejects unchanged password', async () => {
    const { status, data } = await authedApi('/api/users/me/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword: TEST_PASSWORD, newPassword: TEST_PASSWORD }),
    });
    expect(status).toBe(400);
    expect(data.code).toBe('ACCOUNT_PASSWORD_UNCHANGED');
  });

  it('PATCH /api/users/me/password — changes password', async () => {
    const { status, data } = await authedApi('/api/users/me/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD }),
    });
    expect(status).toBe(200);
    expect(data.data.success).toBe(true);
  });

  it('POST /api/auth/login — works with new password and new email', async () => {
    const { status, data } = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: NEW_EMAIL, password: NEW_PASSWORD }),
    });
    expect(status).toBe(200);
    expect(data.data.token).toBeTruthy();
  });

  it('POST /api/auth/login — old email no longer authenticates after change', async () => {
    // Confirms the email change persisted: the original address is gone.
    const { status } = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: TEST_EMAIL, password: NEW_PASSWORD }),
    });
    expect(status).toBe(401);
  });

  it('POST /api/auth/login — old password no longer authenticates after change', async () => {
    // Confirms the password change persisted: the original password is gone.
    const { status } = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: NEW_EMAIL, password: TEST_PASSWORD }),
    });
    expect(status).toBe(401);
  });
});
