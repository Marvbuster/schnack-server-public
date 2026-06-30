import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// POST: Block contact
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ contactId: string }> },
) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const { contactId } = await params;

    const result = await prisma.contact.updateMany({
      where: { id: contactId, userId: auth.userId },
      data: { isBlocked: true },
    });

    if (result.count === 0) {
      return NextResponse.json({ error: 'Kontakt nicht gefunden' }, { status: 404 });
    }

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    return handleRouteError(err, 'Kontakt konnte nicht blockiert werden');
  }
}

// DELETE: Unblock contact
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ contactId: string }> },
) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const { contactId } = await params;

    await prisma.contact.updateMany({
      where: { id: contactId, userId: auth.userId },
      data: { isBlocked: false },
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    return handleRouteError(err, 'Kontakt konnte nicht entsperrt werden');
  }
}
