import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth, comparePassword, validateEmail, normalizeEmail } from '@/lib/auth';
import { disconnectUserSockets } from '@/lib/session-guard';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

export async function PATCH(request: NextRequest) {
  try {
    const auth = await requireAuth(request);
    const body = await request.json();
    const currentPassword = body.currentPassword;

    if (typeof body.newEmail !== 'string' || !validateEmail(normalizeEmail(body.newEmail))) {
      return apiError(request, 'ACCOUNT_EMAIL_INVALID', 400);
    }

    const newEmail = normalizeEmail(body.newEmail);

    const user = await prisma.user.findUnique({ where: { id: auth.userId } });
    if (!user) {
      return apiError(request, 'ACCOUNT_USER_NOT_FOUND', 404);
    }

    const passwordOk = await comparePassword(currentPassword ?? '', user.password);
    if (!passwordOk) {
      return apiError(request, 'ACCOUNT_CURRENT_PASSWORD_WRONG', 401);
    }

    if (newEmail === user.email) {
      return apiError(request, 'ACCOUNT_EMAIL_UNCHANGED', 400);
    }

    const existing = await prisma.user.findUnique({ where: { email: newEmail } });
    if (existing) {
      return apiError(request, 'ACCOUNT_EMAIL_TAKEN', 409);
    }

    // E-Mail ändern + Sessions widerrufen (Audit #16): tokenVersion-Bump invalidiert bestehende
    // Access-Tokens (die tragen zudem die alte E-Mail im Payload), RefreshToken-Revoke verhindert
    // Neuausstellung — nach „E-Mail wegen Kompromittierung geändert" bleiben keine Alt-Sessions.
    const updated = await prisma.user.update({
      where: { id: auth.userId },
      data: { email: newEmail, tokenVersion: { increment: 1 } },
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
    await prisma.refreshToken.updateMany({
      where: { userId: auth.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    // Bestehende Live-Sockets sofort kappen → Clients reconnecten, Refresh wird abgelehnt → Logout.
    disconnectUserSockets(auth.userId);

    return NextResponse.json({ data: updated });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Email konnte nicht geändert werden');
  }
}
