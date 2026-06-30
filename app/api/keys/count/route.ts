import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// Anzahl verbleibender OneTimePreKeys
export async function GET(request: NextRequest) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const count = await prisma.oneTimePreKey.count({
      where: { userId: auth.userId, isUsed: false },
    });

    return NextResponse.json({ data: { count } });
  } catch (err) {
    return handleRouteError(err, 'Key-Anzahl konnte nicht geladen werden');
  }
}
