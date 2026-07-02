import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { hashPassword, validatePassword, normalizeEmail } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// GET: Invite-Details abrufen (für die Registrierungsseite)
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await params;

    const invite = await prisma.invite.findUnique({ where: { code } });

    if (!invite) {
      return NextResponse.json({ error: 'Einladung nicht gefunden' }, { status: 404 });
    }

    if (invite.usedAt) {
      return NextResponse.json({ error: 'Einladung wurde bereits eingelöst' }, { status: 410 });
    }

    if (invite.expiresAt < new Date()) {
      return NextResponse.json({ error: 'Einladung ist abgelaufen' }, { status: 410 });
    }

    return NextResponse.json({
      data: { email: invite.email, expiresAt: invite.expiresAt },
    });
  } catch (err) {
    return handleRouteError(err, 'Fehler beim Laden der Einladung');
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
      return NextResponse.json(
        { error: 'Name, Passwort und Passwort-Bestätigung sind erforderlich' },
        { status: 400 },
      );
    }

    if (password !== passwordConfirm) {
      return NextResponse.json({ error: 'Passwörter stimmen nicht überein' }, { status: 400 });
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      return NextResponse.json({ error: passwordError }, { status: 400 });
    }

    const invite = await prisma.invite.findUnique({ where: { code } });

    if (!invite) {
      return NextResponse.json({ error: 'Einladung nicht gefunden' }, { status: 404 });
    }

    if (invite.usedAt) {
      return NextResponse.json({ error: 'Einladung wurde bereits eingelöst' }, { status: 410 });
    }

    if (invite.expiresAt < new Date()) {
      return NextResponse.json({ error: 'Einladung ist abgelaufen' }, { status: 410 });
    }

    // Legacy-Invites können vor der E-Mail-Normalisierung mit Großbuchstaben
    // gespeichert worden sein → beim Einlösen normalisieren (Login lowercased).
    const inviteEmail = normalizeEmail(invite.email);

    const existingUser = await prisma.user.findUnique({ where: { email: inviteEmail } });
    if (existingUser) {
      return NextResponse.json({ error: 'Benutzer existiert bereits' }, { status: 409 });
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
    return handleRouteError(err, 'Registrierung fehlgeschlagen');
  }
}
