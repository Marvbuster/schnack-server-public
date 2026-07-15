import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { handleRouteError, isRecordNotFound } from '@/lib/route-utils';
import { hashPassword, validateEmail, validatePassword, normalizeEmail } from '@/lib/auth';
import { disconnectUserSockets } from '@/lib/session-guard';
import { apiError } from '@/lib/i18n';

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const admin = requireAdminApi(request);
    const { id } = await params;

    if (id === admin.userId) {
      return apiError(request, 'ADMIN_CANNOT_MODIFY_SELF', 400);
    }

    const body = await request.json();
    const data: Record<string, unknown> = {};

    if (typeof body.isActive === 'boolean') data.isActive = body.isActive;
    if (body.role === 'USER' || body.role === 'ADMIN') data.role = body.role;

    if (typeof body.email === 'string') {
      const email = normalizeEmail(body.email);
      if (!validateEmail(email)) {
        return apiError(request, 'ADMIN_USER_INVALID_EMAIL', 400);
      }
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing && existing.id !== id) {
        return apiError(request, 'ADMIN_USER_EMAIL_REGISTERED', 409);
      }
      data.email = email;
    }

    if (typeof body.password === 'string') {
      const validationError = validatePassword(body.password);
      if (validationError) {
        // validatePassword-Wortlaut bleibt deprecated `error`-Fallback (Auth-Domäne);
        // Contract-Code = ADMIN_PASSWORD_INVALID.
        return NextResponse.json(
          { error: validationError, code: 'ADMIN_PASSWORD_INVALID' },
          { status: 400 },
        );
      }
      data.password = await hashPassword(body.password);
    }

    if (Object.keys(data).length === 0) {
      return apiError(request, 'ADMIN_NO_CHANGES', 400);
    }

    // Token-Widerruf (Audit #14/#16): Deaktivierung, E-Mail- oder Passwort-Reset durch den Admin
    // invalidiert alle bestehenden Sessions des Users — tokenVersion-Bump (Access-Tokens sofort
    // ungültig) + RefreshToken-Revoke (keine Neuausstellung).
    const revokeSessions = data.isActive === false || 'email' in data || 'password' in data;
    if (revokeSessions) data.tokenVersion = { increment: 1 };

    const user = await prisma.user.update({
      where: { id },
      data,
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });

    if (revokeSessions) {
      await prisma.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      // Bestehende Live-Sockets des Users sofort kappen → Reconnect-Refusal → Logout.
      disconnectUserSockets(id);
    }

    return NextResponse.json({ data: user });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse(request);
    }
    if (isRecordNotFound(err)) {
      return apiError(request, 'ADMIN_USER_NOT_FOUND', 404);
    }
    return handleRouteError(request, err, 'Benutzer konnte nicht aktualisiert werden');
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const admin = requireAdminApi(request);
    const { id } = await params;

    if (id === admin.userId) {
      return apiError(request, 'ADMIN_CANNOT_DELETE_SELF', 400);
    }

    await prisma.user.delete({ where: { id } });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse(request);
    }
    if (isRecordNotFound(err)) {
      return apiError(request, 'ADMIN_USER_NOT_FOUND', 404);
    }
    return handleRouteError(request, err, 'Benutzer konnte nicht gelöscht werden');
  }
}
