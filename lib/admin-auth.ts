import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { NextRequest, NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';
import { apiError } from '@/lib/i18n';

// Separate admin signing secret (defense-in-depth: a leaked user-token secret
// must not forge admin sessions). Falls back to JWT_SECRET if unset, so existing
// deployments keep working until ADMIN_JWT_SECRET is configured.
const ADMIN_SECRET = process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET!;
const COOKIE_NAME = 'admin_session';
const SESSION_TTL = 8 * 60 * 60; // 8 Stunden

interface AdminPayload {
  userId: string;
  email: string;
  role: 'ADMIN';
}

// MARK: - Token generieren

export function generateAdminToken(userId: string, email: string): string {
  return jwt.sign(
    { userId, email, role: 'ADMIN' } satisfies AdminPayload,
    ADMIN_SECRET,
    { expiresIn: SESSION_TTL },
  );
}

// MARK: - Cookie auf Response setzen (für API Routes)

export function setAdminCookie(response: NextResponse, token: string): NextResponse {
  response.cookies.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL,
  });
  return response;
}

// MARK: - Cookie setzen (für Server Actions)

export async function createAdminSession(userId: string, email: string): Promise<void> {
  const token = generateAdminToken(userId, email);
  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL,
  });
}

// MARK: - Cookie löschen

export async function destroyAdminSession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_NAME);
}

// MARK: - Session verifizieren

export async function verifyAdminSession(): Promise<AdminPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  // Stryker disable next-line ConditionalExpression: equivalent — when token is falsy ('' / undefined) the fall-through jwt.verify(token) throws and is caught below, also yielding null.
  if (!token) return null;

  try {
    const payload = jwt.verify(token, ADMIN_SECRET, { algorithms: ['HS256'] }) as AdminPayload;
    if (payload.role !== 'ADMIN') return null;
    return payload;
  } catch {
    return null;
  }
}

// MARK: - Für Server Components

export async function requireAdmin(): Promise<AdminPayload> {
  const admin = await verifyAdminSession();
  if (!admin) redirect('/admin-login');
  return admin;
}

// MARK: - Für API Routes

export function requireAdminApi(request: NextRequest): AdminPayload {
  const token = request.cookies.get(COOKIE_NAME)?.value;
  // Stryker disable next-line ConditionalExpression,BlockStatement: equivalent — skipping this guard makes the fall-through jwt.verify(undefined) throw, caught below and re-thrown as the identical 'AdminUnauthorized'.
  if (!token) {
    throw new Error('AdminUnauthorized');
  }

  try {
    const payload = jwt.verify(token, ADMIN_SECRET, { algorithms: ['HS256'] }) as AdminPayload;
    // Stryker disable next-line StringLiteral: equivalent — this throw is inside the try; any message is caught below and re-thrown as the fixed 'AdminUnauthorized'.
    if (payload.role !== 'ADMIN') throw new Error('AdminUnauthorized');
    return payload;
  } catch {
    throw new Error('AdminUnauthorized');
  }
}

// MARK: - Error Response Helper

// Hybrid-Contract (specs/api-error-codes.md §3.2): stabiler `code` +
// lokalisierter `error`-Fallback. Braucht den Request für die Locale-Verhandlung.
export function adminUnauthorizedResponse(req: { headers: Headers }) {
  return apiError(req, 'ADMIN_UNAUTHORIZED', 401);
}
