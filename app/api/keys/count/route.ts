import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// Anzahl verbleibender OneTimePreKeys
export async function GET(request: NextRequest) {
  const auth = await getAuthFromRequest(request);
  if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

  try {
    const count = await prisma.oneTimePreKey.count({
      where: { userId: auth.userId, isUsed: false },
    });

    return NextResponse.json({ data: { count } });
  } catch (err) {
    return handleRouteError(request, err, 'Key-Anzahl konnte nicht geladen werden');
  }
}
