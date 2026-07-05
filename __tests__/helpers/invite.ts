import { prisma } from '@/lib/prisma';
import { randomBytes } from 'node:crypto';

/**
 * Geteilter Live-Test-Helper: ein echtes Konto über den Invite-Flow anlegen.
 *
 * Seit /api/auth/register invite-only ist (403 INVITE_ONLY, siehe
 * specs/registration-invite-only.md) ist der Web-Invite-Flow der EINZIGE
 * Registrierungsweg. Damit die Live-Integration-Suites weiterhin frische Accounts
 * bekommen, bildet dieser Helper den Flow nach:
 *
 *   1. Invite-Zeile direkt via Prisma seeden  — kein Admin-Login, kein Auth-Rate-Limit
 *   2. POST /api/invite/[code]                 — legt den User an (201)
 *   3. POST /api/auth/login                    — server-signiertes JWT + refreshToken
 *
 * Schritt 2/3 laufen über HTTP gegen den Live-Server (BASE_URL); Login ist
 * auth-rate-limited (10/min/IP), daher 429-resilient mit Retry.
 */

export interface CreatedUser {
  token: string;
  refreshToken: string;
  user: { id: string; email: string; name: string; [key: string]: unknown };
}

async function postJson(
  url: string,
  body: unknown,
  { maxRetries = 12, waitMs = 6000 }: { maxRetries?: number; waitMs?: number } = {},
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status !== 429 || attempt >= maxRetries) return res;
    const ra = Number(res.headers.get('retry-after'));
    await new Promise((r) => setTimeout(r, Number.isFinite(ra) && ra > 0 ? ra * 1000 : waitMs));
  }
}

export async function createUserViaInvite(
  baseUrl: string,
  opts: { email: string; password: string; name: string },
): Promise<CreatedUser> {
  const email = opts.email.trim().toLowerCase();
  const code = randomBytes(16).toString('base64url');

  // 1. Invite direkt seeden (createdBy ist ein reiner String, keine FK → Platzhalter ok).
  await prisma.invite.create({
    data: {
      code,
      email,
      createdBy: 'e2e-invite-helper',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });

  // 2. Invite einlösen → User wird angelegt (201).
  const redeem = await postJson(`${baseUrl}/api/invite/${code}`, {
    name: opts.name,
    password: opts.password,
    passwordConfirm: opts.password,
  });
  if (redeem.status !== 201) {
    throw new Error(`invite redeem failed: ${redeem.status} ${await redeem.text()}`);
  }

  // 3. Einloggen → server-signiertes Token-Paar (register gibt keins mehr aus).
  const login = await postJson(`${baseUrl}/api/auth/login`, {
    email,
    password: opts.password,
  });
  const json = await login.json();
  if (login.status !== 200 || !json?.data?.token) {
    throw new Error(`login after invite failed: ${login.status} ${JSON.stringify(json)}`);
  }
  return {
    token: json.data.token,
    refreshToken: json.data.refreshToken,
    user: json.data.user,
  };
}
