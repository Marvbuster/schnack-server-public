import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  requireAuth,
  comparePassword,
  hashPassword,
  validatePassword,
} from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

export async function PATCH(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const body = await request.json();
    const currentPassword = body.currentPassword;
    const newPassword = body.newPassword;

    const user = await prisma.user.findUnique({ where: { id: auth.userId } });
    if (!user) {
      return NextResponse.json({ error: 'Nutzer nicht gefunden' }, { status: 404 });
    }

    const passwordOk = await comparePassword(currentPassword ?? '', user.password);
    if (!passwordOk) {
      return NextResponse.json({ error: 'Aktuelles Passwort ist falsch' }, { status: 401 });
    }

    const validationError = validatePassword(newPassword ?? '');
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    if (newPassword === currentPassword) {
      return NextResponse.json(
        { error: 'Neues Passwort muss sich vom alten unterscheiden' },
        { status: 400 },
      );
    }

    await prisma.user.update({
      where: { id: auth.userId },
      data: { password: await hashPassword(newPassword) },
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Passwort konnte nicht geändert werden');
  }
}
