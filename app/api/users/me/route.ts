import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { prisma } from '@/lib/prisma';
import {
  requireAuth,
  getAuthFromRequest,
  comparePassword,
  hashPassword,
} from '@/lib/auth';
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

// DELETE: Konto-Löschung als anonymer Tombstone (specs/appstore-compliance.md §1,
// Apple Guideline 5.1.1(v)). Re-Auth per Passwort. Purged personenbezogene Daten +
// Krypto-Material, übergibt Gruppen-Admin-Rollen und anonymisiert die User-Zeile.
// FKs ohne Cascade (GameSession) bleiben so intakt → "Gelöschter Nutzer".
export async function DELETE(request: NextRequest) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json().catch(() => ({}));
    const password: string = body?.password ?? '';

    const user = await prisma.user.findUnique({ where: { id: auth.userId } });
    if (!user) {
      return NextResponse.json({ error: 'Nutzer nicht gefunden' }, { status: 404 });
    }
    if (user.isDeleted) {
      return NextResponse.json({ error: 'Konto bereits gelöscht' }, { status: 410 });
    }

    const passwordOk = await comparePassword(password, user.password);
    if (!passwordOk) {
      return NextResponse.json({ error: 'Passwort falsch' }, { status: 401 });
    }

    const userId = auth.userId;
    const now = new Date();

    // Gruppen-Conversations, in denen der User aktiver ADMIN ist → Übergabe/Löschung.
    const adminGroups = await prisma.conversationParticipant.findMany({
      where: {
        userId,
        leftAt: null,
        role: 'ADMIN',
        conversation: { type: 'GROUP' },
      },
      select: { conversationId: true },
    });

    // Alle aktiven Teilnahmen (für Socket user:left nach der Transaktion).
    const activeParticipations = await prisma.conversationParticipant.findMany({
      where: { userId, leftAt: null },
      select: { conversationId: true },
    });

    // Unbrauchbarer bcrypt-Hash aus langem Zufalls-String (kein Login mehr möglich).
    const deadPassword = await hashPassword(randomBytes(48).toString('hex'));

    await prisma.$transaction(async (tx) => {
      // 1. Gruppen-Admin-Übergabe
      for (const g of adminGroups) {
        const [nextAdmin] = await tx.conversationParticipant.findMany({
          where: {
            conversationId: g.conversationId,
            leftAt: null,
            userId: { not: userId },
          },
          orderBy: { joinedAt: 'asc' },
          take: 1,
          select: { id: true },
        });

        if (nextAdmin) {
          await tx.conversationParticipant.update({
            where: { id: nextAdmin.id },
            data: { role: 'ADMIN' },
          });
        } else {
          // Letztes aktives Mitglied → Conversation + Messages (Cascade) löschen.
          await tx.conversation.delete({ where: { id: g.conversationId } });
        }
      }

      // 2. Purge personenbezogener Daten + Krypto-Material
      await tx.refreshToken.deleteMany({ where: { userId } });
      await tx.preKeyBundle.deleteMany({ where: { userId } });
      await tx.oneTimePreKey.deleteMany({ where: { userId } });
      await tx.keyBackup.deleteMany({ where: { userId } });
      await tx.userSettings.deleteMany({ where: { userId } });
      await tx.contact.deleteMany({
        where: { OR: [{ userId }, { contactId: userId }] },
      });
      // Verlässt alle noch aktiven Chats (deleted Conversations sind schon weg).
      await tx.conversationParticipant.updateMany({
        where: { userId, leftAt: null },
        data: { leftAt: now },
      });

      // 3. Anonymisieren (Tombstone)
      await tx.user.update({
        where: { id: userId },
        data: {
          name: 'Gelöschter Nutzer',
          email: `deleted+${userId}@deleted.invalid`,
          avatarUrl: null,
          statusText: null,
          password: deadPassword,
          pushToken: null,
          pushPlatform: null,
          isOnline: false,
          isActive: false,
          isDeleted: true,
          deletedAt: now,
        },
      });
    });

    // 4. Socket-Benachrichtigung
    const io = (globalThis as any).io;
    if (io) {
      for (const p of activeParticipations) {
        io.to(`conversation:${p.conversationId}`).emit('user:left', { userId });
      }
      io.to(`user:${userId}`).emit('user:deleted', { userId });
    }

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    return handleRouteError(err, 'Konto konnte nicht gelöscht werden');
  }
}
