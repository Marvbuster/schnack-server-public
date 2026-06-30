import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { handleRouteError, isRecordNotFound } from '@/lib/route-utils';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    requireAdminApi(request);
    const { id } = await params;

    await prisma.invite.delete({ where: { id } });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse();
    }
    if (isRecordNotFound(err)) {
      return NextResponse.json({ error: 'Einladung nicht gefunden' }, { status: 404 });
    }
    return handleRouteError(err, 'Einladung konnte nicht gelöscht werden');
  }
}
