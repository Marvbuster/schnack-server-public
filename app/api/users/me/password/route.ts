import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  requireAuth,
  comparePassword,
  hashPassword,
  validatePassword,
} from '@/lib/auth';
import { disconnectUserSockets } from '@/lib/session-guard';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

export async function PATCH(request: NextRequest) {
  try {
    const auth = await requireAuth(request);
    const body = await request.json();
    const currentPassword = body.currentPassword;
    const newPassword = body.newPassword;

    const user = await prisma.user.findUnique({ where: { id: auth.userId } });
    if (!user) {
      return apiError(request, 'ACCOUNT_USER_NOT_FOUND', 404);
    }

    const passwordOk = await comparePassword(currentPassword ?? '', user.password);
    if (!passwordOk) {
      return apiError(request, 'ACCOUNT_CURRENT_PASSWORD_WRONG', 401);
    }

    const validationError = validatePassword(newPassword ?? '');
    if (validationError) {
      // Contract-Code ACCOUNT_PASSWORD_INVALID; der konkrete validatePassword-
      // Wortlaut (lib/auth, Auth-/Account-Domäne) bleibt deprecated `error`-Fallback.
      return NextResponse.json(
        { error: validationError, code: 'ACCOUNT_PASSWORD_INVALID' },
        { status: 400 },
      );
    }

    if (newPassword === currentPassword) {
      return apiError(request, 'ACCOUNT_PASSWORD_UNCHANGED', 400);
    }

    // Passwort ändern + Sessions widerrufen (Audit #16): tokenVersion-Bump macht ALLE
    // bestehenden Access-Tokens sofort ungültig, RefreshToken-Revoke verhindert Neuausstellung.
    await prisma.user.update({
      where: { id: auth.userId },
      data: { password: await hashPassword(newPassword), tokenVersion: { increment: 1 } },
    });
    await prisma.refreshToken.updateMany({
      where: { userId: auth.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    // Bestehende Live-Sockets sofort kappen → Clients reconnecten, Refresh wird abgelehnt → Logout.
    disconnectUserSockets(auth.userId);

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Passwort konnte nicht geändert werden');
  }
}
