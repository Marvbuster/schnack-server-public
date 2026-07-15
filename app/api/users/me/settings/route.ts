import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// GET: Get user settings
export async function GET(request: NextRequest) {
  const auth = await getAuthFromRequest(request);
  if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

  try {
    let settings = await prisma.userSettings.findUnique({
      where: { userId: auth.userId },
    });

    if (!settings) {
      settings = await prisma.userSettings.create({
        data: { userId: auth.userId },
      });
    }

    return NextResponse.json({
      data: {
        showLastSeen: settings.showLastSeen,
        showOnlineStatus: settings.showOnlineStatus,
        showReadReceipts: settings.showReadReceipts,
        notificationSound: settings.notificationSound,
        notificationPreview: settings.notificationPreview,
        showPushPreview: settings.showPushPreview,
      },
    });
  } catch (err) {
    return handleRouteError(request, err, 'Einstellungen konnten nicht geladen werden');
  }
}

// PATCH: Update user settings
export async function PATCH(request: NextRequest) {
  const auth = await getAuthFromRequest(request);
  if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

  try {
    const body = await request.json();

    const updateData: Record<string, unknown> = {};
    const allowedFields = [
      'showLastSeen', 'showOnlineStatus', 'showReadReceipts',
      'notificationSound', 'notificationPreview', 'showPushPreview',
    ];

    for (const field of allowedFields) {
      if (field in body) updateData[field] = body[field];
    }

    const settings = await prisma.userSettings.upsert({
      where: { userId: auth.userId },
      update: updateData,
      create: { userId: auth.userId, ...updateData },
    });

    return NextResponse.json({
      data: {
        showLastSeen: settings.showLastSeen,
        showOnlineStatus: settings.showOnlineStatus,
        showReadReceipts: settings.showReadReceipts,
        notificationSound: settings.notificationSound,
        notificationPreview: settings.notificationPreview,
        showPushPreview: settings.showPushPreview,
      },
    });
  } catch (err) {
    return handleRouteError(request, err, 'Einstellungen konnten nicht gespeichert werden');
  }
}
