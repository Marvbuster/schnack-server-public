import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth, comparePassword, validateEmail, normalizeEmail } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

export async function PATCH(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const body = await request.json();
    const currentPassword = body.currentPassword;

    if (typeof body.newEmail !== 'string' || !validateEmail(normalizeEmail(body.newEmail))) {
      return NextResponse.json({ error: 'Ungültige Email-Adresse' }, { status: 400 });
    }

    const newEmail = normalizeEmail(body.newEmail);

    const user = await prisma.user.findUnique({ where: { id: auth.userId } });
    if (!user) {
      return NextResponse.json({ error: 'Nutzer nicht gefunden' }, { status: 404 });
    }

    const passwordOk = await comparePassword(currentPassword ?? '', user.password);
    if (!passwordOk) {
      return NextResponse.json({ error: 'Aktuelles Passwort ist falsch' }, { status: 401 });
    }

    if (newEmail === user.email) {
      return NextResponse.json(
        { error: 'Das ist bereits deine Email-Adresse' },
        { status: 400 },
      );
    }

    const existing = await prisma.user.findUnique({ where: { email: newEmail } });
    if (existing) {
      return NextResponse.json(
        { error: 'Diese Email ist bereits registriert' },
        { status: 409 },
      );
    }

    const updated = await prisma.user.update({
      where: { id: auth.userId },
      data: { email: newEmail },
      select: {
        id: true,
        email: true,
        name: true,
        avatarUrl: true,
        statusText: true,
        lastSeen: true,
        isOnline: true,
        createdAt: true,
      },
    });

    return NextResponse.json({ data: updated });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Email konnte nicht geändert werden');
  }
}
