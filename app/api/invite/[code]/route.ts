import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { hashPassword, validatePassword, normalizeEmail } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// GET: Invite-Details abrufen (für die Registrierungsseite)
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await params;

    const invite = await prisma.invite.findUnique({ where: { code } });

    if (!invite) {
      return apiError(_request, 'INVITE_NOT_FOUND', 404);
    }

    if (invite.usedAt) {
      return apiError(_request, 'INVITE_ALREADY_USED', 410);
    }

    if (invite.expiresAt < new Date()) {
      return apiError(_request, 'INVITE_EXPIRED', 410);
    }

    return NextResponse.json({
      data: { email: invite.email, expiresAt: invite.expiresAt },
    });
  } catch (err) {
    return handleRouteError(_request, err, 'Fehler beim Laden der Einladung');
  }
}

// POST: Registrierung mit Invite
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await params;
    const { name, password, passwordConfirm } = await request.json();

    if (!name || !password || !passwordConfirm) {
      return apiError(request, 'INVITE_REGISTRATION_FIELDS_REQUIRED', 400);
    }

    if (password !== passwordConfirm) {
      return apiError(request, 'INVITE_PASSWORD_MISMATCH', 400);
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      // Contract-Code INVITE_PASSWORD_INVALID; der konkrete validatePassword-
      // Wortlaut (lib/auth) bleibt deprecated `error`-Fallback.
      return NextResponse.json(
        { error: passwordError, code: 'INVITE_PASSWORD_INVALID' },
        { status: 400 },
      );
    }

    const invite = await prisma.invite.findUnique({ where: { code } });

    if (!invite) {
      return apiError(request, 'INVITE_NOT_FOUND', 404);
    }

    if (invite.usedAt) {
      return apiError(request, 'INVITE_ALREADY_USED', 410);
    }

    if (invite.expiresAt < new Date()) {
      return apiError(request, 'INVITE_EXPIRED', 410);
    }

    // Legacy-Invites können vor der E-Mail-Normalisierung mit Großbuchstaben
    // gespeichert worden sein → beim Einlösen normalisieren (Login lowercased).
    const inviteEmail = normalizeEmail(invite.email);

    const existingUser = await prisma.user.findUnique({ where: { email: inviteEmail } });
    if (existingUser) {
      return apiError(request, 'INVITE_USER_EXISTS', 409);
    }

    const hashedPassword = await hashPassword(password);

    const user = await prisma.$transaction(async (tx) => {
      const newUser = await tx.user.create({
        data: {
          email: inviteEmail,
          password: hashedPassword,
          name,
          settings: { create: {} },
        },
      });

      await tx.invite.update({
        where: { id: invite.id },
        data: { usedAt: new Date(), usedBy: newUser.id },
      });

      return newUser;
    });

    return NextResponse.json({
      data: { message: 'Registrierung erfolgreich', userId: user.id },
    }, { status: 201 });
  } catch (err) {
    return handleRouteError(request, err, 'Registrierung fehlgeschlagen');
  }
}
