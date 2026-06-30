import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// DELETE: Remove contact
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ contactId: string }> },
) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const { contactId } = await params;

    await prisma.contact.deleteMany({
      where: { id: contactId, userId: auth.userId },
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    return handleRouteError(err, 'Kontakt konnte nicht entfernt werden');
  }
}

// PATCH: Update contact (nickname, isFavorite)
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ contactId: string }> },
) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const { contactId } = await params;
    const body = await request.json();

    const updateData: Record<string, unknown> = {};
    if ('nickname' in body) updateData.nickname = body.nickname;
    if ('isFavorite' in body) updateData.isFavorite = body.isFavorite;

    const contact = await prisma.contact.updateMany({
      where: { id: contactId, userId: auth.userId },
      data: updateData,
    });

    if (contact.count === 0) {
      return NextResponse.json({ error: 'Kontakt nicht gefunden' }, { status: 404 });
    }

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    return handleRouteError(err, 'Kontakt konnte nicht aktualisiert werden');
  }
}
