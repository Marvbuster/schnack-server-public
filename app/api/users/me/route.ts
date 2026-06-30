import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// PATCH: Update own profile
export async function PATCH(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const body = await request.json();

    const updateData: Record<string, unknown> = {};
    if ('name' in body) {
      // name darf nicht leer/null/whitespace sein (non-null Spalte) — sonst 400 statt DB-Constraint-500
      if (typeof body.name !== 'string' || body.name.trim().length === 0) {
        return NextResponse.json(
          { error: 'Name darf nicht leer sein' },
          { status: 400 },
        );
      }
      updateData.name = body.name;
    }
    if ('statusText' in body) updateData.statusText = body.statusText;

    const user = await prisma.user.update({
      where: { id: auth.userId },
      data: updateData,
      select: {
        id: true,
        email: true,
        name: true,
        avatarUrl: true,
        statusText: true,
      },
    });

    return NextResponse.json({ data: user });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Profil-Update fehlgeschlagen');
  }
}
