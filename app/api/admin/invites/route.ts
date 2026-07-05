import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { validateEmail, normalizeEmail } from '@/lib/auth';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { randomBytes } from 'crypto';
import { handleRouteError } from '@/lib/route-utils';

const INVITE_TTL_DAYS = 14;
// Wählbare TTLs im Admin-Dropdown (Tage). Serverseitig gewhitelistet.
const ALLOWED_TTL_DAYS = [7, 14, 30, 60];

function generateCode(): string {
  return randomBytes(16).toString('base64url');
}

export async function GET(request: NextRequest) {
  try {
    requireAdminApi(request);

    const invites = await prisma.invite.findMany({
      orderBy: { createdAt: 'desc' },
    });

    const now = new Date();
    const enriched = invites.map((inv) => ({
      ...inv,
      status: inv.usedAt
        ? ('used' as const)
        : inv.expiresAt < now
          ? ('expired' as const)
          : ('pending' as const),
    }));

    return NextResponse.json({ data: enriched });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse();
    }
    return handleRouteError(err, 'Fehler beim Laden der Einladungen');
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = requireAdminApi(request);
    const { email: rawEmail, ttlDays: rawTtl } = await request.json();
    const email = normalizeEmail(rawEmail);

    if (!email || !validateEmail(email)) {
      return NextResponse.json({ error: 'Gültige E-Mail-Adresse erforderlich' }, { status: 400 });
    }

    // TTL wählbar (Dropdown): erlaubte Werte whitelisten, Default = INVITE_TTL_DAYS.
    const ttlDays = ALLOWED_TTL_DAYS.includes(rawTtl) ? rawTtl : INVITE_TTL_DAYS;

    // Prüfen ob User schon existiert
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      return NextResponse.json({ error: 'Benutzer mit dieser E-Mail existiert bereits' }, { status: 409 });
    }

    // Prüfen ob offene Einladung existiert
    const existingInvite = await prisma.invite.findFirst({
      where: { email, usedAt: null, expiresAt: { gt: new Date() } },
    });
    if (existingInvite) {
      return NextResponse.json({ error: 'Offene Einladung für diese E-Mail existiert bereits' }, { status: 409 });
    }

    const code = generateCode();
    const invite = await prisma.invite.create({
      data: {
        code,
        email,
        createdBy: admin.userId,
        expiresAt: new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000),
      },
    });

    const baseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';
    const inviteUrl = `${baseUrl}/invite/${code}`;

    return NextResponse.json({
      data: { ...invite, url: inviteUrl },
    }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse();
    }
    return handleRouteError(err, 'Einladung konnte nicht erstellt werden');
  }
}
