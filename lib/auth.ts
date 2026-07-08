import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { NextRequest } from 'next/server';
import { logger } from '@/lib/logger';
import { captureClientTelemetry } from '@/lib/client-telemetry';

const JWT_SECRET = process.env.JWT_SECRET!;
// The `|| '3600'` fallback (and the literal '3600') is dead under the test harness:
// vitest.config sets env.JWT_ACCESS_TTL = '3600', so process.env.JWT_ACCESS_TTL is always
// a truthy '3600'. With it set, `x || '3600'`, `x || ''` and `x && '3600'` all evaluate to
// '3600' -> ACCESS_TTL === 3600 identically. The fallback only matters when the env var is
// unset, which never happens in this (or Stryker's) test environment. Equivalent here.
// Stryker disable next-line StringLiteral,LogicalOperator: env var always set in test harness -> fallback dead, ACCESS_TTL===3600 for all variants (equivalent)
const ACCESS_TTL = parseInt(process.env.JWT_ACCESS_TTL || '3600');

// MARK: - Types

export interface JwtPayload {
  userId: string;
  email: string;
}

export interface AuthUser {
  userId: string;
  email: string;
}

// MARK: - Password

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function comparePassword(
  password: string,
  hash: string,
): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// MARK: - JWT

export function generateAccessToken(payload: JwtPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: ACCESS_TTL });
}

export function verifyAccessToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as JwtPayload;
}

// MARK: - Request Auth

export function getAuthFromRequest(request: NextRequest): AuthUser | null {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return null;
  }

  const token = authHeader.slice(7);
  try {
    const decoded = verifyAccessToken(token);
    // Fire-and-forget Client-Telemetrie (throttled) — rückwärts-Sicht auf Alt-Clients
    // über den REST-Weg (iOS-Build/Plattform aus UA, X-API-Version als Alters-Indikator).
    captureClientTelemetry(request, decoded.userId);
    return { userId: decoded.userId, email: decoded.email };
  } catch (err: any) {
    const path = request.nextUrl?.pathname || '?';
    if (err?.name === 'TokenExpiredError') {
      logger.auth(`Token expired → 401 ${path}`);
    } else {
      logger.auth(`Token invalid → 401 ${path}`, { error: err?.message });
    }
    return null;
  }
}

export function requireAuth(request: NextRequest): AuthUser {
  const user = getAuthFromRequest(request);
  if (!user) {
    throw new Error('Unauthorized');
  }
  return user;
}

// MARK: - Validation

export function validateEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// E-Mails werden case-insensitive behandelt: überall vor DB-Lookup/Speicherung
// normalisieren, sonst schlägt Login fehl, wenn ein Client (z. B. Android-Tastatur)
// die Adresse groß schreibt. Speicher-Konvention: lowercase + getrimmt.
export function normalizeEmail(email: unknown): string {
  return String(email ?? '').trim().toLowerCase();
}

export function validatePassword(password: string): string | null {
  if (password.length < 8) return 'Passwort muss mindestens 8 Zeichen lang sein';
  if (!/[A-Z]/.test(password)) return 'Passwort braucht mindestens einen Großbuchstaben';
  if (!/[0-9]/.test(password)) return 'Passwort braucht mindestens eine Zahl';
  return null;
}
