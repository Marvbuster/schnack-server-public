import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { handleRouteError, isRecordNotFound } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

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
      return adminUnauthorizedResponse(request);
    }
    if (isRecordNotFound(err)) {
      return apiError(request, 'ADMIN_INVITE_NOT_FOUND', 404);
    }
    return handleRouteError(request, err, 'Einladung konnte nicht gelöscht werden');
  }
}
