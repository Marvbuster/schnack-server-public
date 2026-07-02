import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { handleRouteError, isRecordNotFound } from '@/lib/route-utils';
import { hashPassword, validateEmail, validatePassword, normalizeEmail } from '@/lib/auth';

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const admin = requireAdminApi(request);
    const { id } = await params;

    if (id === admin.userId) {
      return NextResponse.json(
        { error: 'Du kannst dich nicht selbst ändern' },
        { status: 400 },
      );
    }

    const body = await request.json();
    const data: Record<string, unknown> = {};

    if (typeof body.isActive === 'boolean') data.isActive = body.isActive;
    if (body.role === 'USER' || body.role === 'ADMIN') data.role = body.role;

    if (typeof body.email === 'string') {
      const email = normalizeEmail(body.email);
      if (!validateEmail(email)) {
        return NextResponse.json({ error: 'Ungültige Email-Adresse' }, { status: 400 });
      }
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing && existing.id !== id) {
        return NextResponse.json(
          { error: 'Diese Email ist bereits registriert' },
          { status: 409 },
        );
      }
      data.email = email;
    }

    if (typeof body.password === 'string') {
      const validationError = validatePassword(body.password);
      if (validationError) {
        return NextResponse.json({ error: validationError }, { status: 400 });
      }
      data.password = await hashPassword(body.password);
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: 'Keine Änderungen angegeben' }, { status: 400 });
    }

    const user = await prisma.user.update({
      where: { id },
      data,
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });

    return NextResponse.json({ data: user });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse();
    }
    if (isRecordNotFound(err)) {
      return NextResponse.json({ error: 'Benutzer nicht gefunden' }, { status: 404 });
    }
    return handleRouteError(err, 'Benutzer konnte nicht aktualisiert werden');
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
      return NextResponse.json(
        { error: 'Du kannst dich nicht selbst löschen' },
        { status: 400 },
      );
    }

    await prisma.user.delete({ where: { id } });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse();
    }
    if (isRecordNotFound(err)) {
      return NextResponse.json({ error: 'Benutzer nicht gefunden' }, { status: 404 });
    }
    return handleRouteError(err, 'Benutzer konnte nicht gelöscht werden');
  }
}
