import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// POST: Register push token
export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const { token, platform } = await request.json();

    if (!token || !platform) {
      return NextResponse.json(
        { error: 'token und platform erforderlich' },
        { status: 400 },
      );
    }

    if (!['ios', 'android'].includes(platform)) {
      return NextResponse.json(
        { error: 'platform muss "ios" oder "android" sein' },
        { status: 400 },
      );
    }

    await prisma.user.update({
      where: { id: auth.userId },
      data: { pushToken: token, pushPlatform: platform },
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Push-Token-Registrierung fehlgeschlagen');
  }
}

// DELETE: Unregister push token
export async function DELETE(request: NextRequest) {
  try {
    const auth = requireAuth(request);

    await prisma.user.update({
      where: { id: auth.userId },
      data: { pushToken: null, pushPlatform: null },
    });

    return NextResponse.json({ data: { success: true } });
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
}
