import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

function requireAdmin(request: NextRequest) {
  const secret = request.headers.get('x-admin-secret');
  const expected = process.env.ADMIN_PASSWORD;
  if (!secret || !expected || secret !== expected) {
    throw new Error('Forbidden');
  }
}

// DELETE: Alle @schnack.test User und deren Daten löschen
export async function DELETE(request: NextRequest) {
  try {
    requireAdmin(request);

    const testUsers = await prisma.user.findMany({
      where: { email: { contains: '@schnack.test' } },
      select: { id: true },
    });

    if (testUsers.length === 0) {
      return NextResponse.json({ data: { message: 'Keine Test-User gefunden', deleted: 0 } });
    }

    const userIds = testUsers.map((u) => u.id);
    const results: Record<string, number> = {};

    const steps: [string, Promise<{ count: number }>][] = [
      ['messageRecipients', prisma.messageRecipient.deleteMany({ where: { message: { senderId: { in: userIds } } } })],
      ['messageReceipts', prisma.messageReceipt.deleteMany({ where: { userId: { in: userIds } } })],
      ['messages', prisma.message.deleteMany({ where: { senderId: { in: userIds } } })],
      ['participants', prisma.conversationParticipant.deleteMany({ where: { userId: { in: userIds } } })],
      ['contacts', prisma.contact.deleteMany({ where: { OR: [{ userId: { in: userIds } }, { contactId: { in: userIds } }] } })],
      ['keyBackups', prisma.keyBackup.deleteMany({ where: { userId: { in: userIds } } })],
      ['preKeyBundles', prisma.preKeyBundle.deleteMany({ where: { userId: { in: userIds } } })],
      ['oneTimePreKeys', prisma.oneTimePreKey.deleteMany({ where: { userId: { in: userIds } } })],
      ['refreshTokens', prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } })],
      ['userSettings', prisma.userSettings.deleteMany({ where: { userId: { in: userIds } } })],
      ['users', prisma.user.deleteMany({ where: { id: { in: userIds } } })],
    ];

    for (const [name, promise] of steps) {
      const result = await promise;
      if (result.count > 0) results[name] = result.count;
    }

    // Leere Konversationen aufräumen
    const emptyConvs = await prisma.conversation.findMany({
      where: { participants: { none: {} } },
      select: { id: true },
    });
    if (emptyConvs.length > 0) {
      await prisma.conversation.deleteMany({
        where: { id: { in: emptyConvs.map((c) => c.id) } },
      });
      results['emptyConversations'] = emptyConvs.length;
    }

    return NextResponse.json({
      data: {
        message: `${testUsers.length} Test-User gelöscht`,
        deleted: testUsers.length,
        details: results,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Forbidden') {
      return apiError(request, 'ADMIN_FORBIDDEN', 403);
    }
    return handleRouteError(request, err, 'Cleanup fehlgeschlagen');
  }
}
