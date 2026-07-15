import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// UGC-Meldung (specs/appstore-compliance.md §2, Apple Guideline 1.2).
const VALID_REASONS = ['spam', 'harassment', 'abuse', 'other'] as const;

// POST: Nutzer/Inhalt melden. Doppel-Reports (gleicher reporter+reported binnen
// 24h) werden idempotent toleriert — kein Duplikat, trotzdem 201.
export async function POST(request: NextRequest) {
  const auth = await getAuthFromRequest(request);
  if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

  try {
    const body = await request.json().catch(() => ({}));
    const { reportedUserId, conversationId, messageId, reason, note } = body ?? {};

    if (typeof reportedUserId !== 'string' || reportedUserId.length === 0) {
      return apiError(request, 'REPORT_TARGET_REQUIRED', 400);
    }
    if (!VALID_REASONS.includes(reason)) {
      return apiError(request, 'REPORT_INVALID_REASON', 400);
    }
    if (reportedUserId === auth.userId) {
      return apiError(request, 'REPORT_SELF', 400);
    }

    // Idempotenz: existierende PENDING-Meldung desselben Reporters gegen denselben
    // Nutzer innerhalb von 24h → kein Duplikat anlegen.
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const existing = await prisma.report.findFirst({
      where: {
        reportedUserId,
        reportedByUserId: auth.userId,
        status: 'PENDING',
        createdAt: { gte: since },
      },
      select: { id: true },
    });

    if (!existing) {
      await prisma.report.create({
        data: {
          reportedUserId,
          reportedByUserId: auth.userId,
          conversationId: typeof conversationId === 'string' ? conversationId : null,
          messageId: typeof messageId === 'string' ? messageId : null,
          reason,
          note: typeof note === 'string' ? note : null,
        },
      });
    }

    return NextResponse.json({ data: { success: true } }, { status: 201 });
  } catch (err) {
    return handleRouteError(request, err, 'Meldung konnte nicht erstellt werden');
  }
}
