import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { checkGroupRole, rankOf } from '@/lib/group-permissions';

// DELETE: Remove member from group
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; uid: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId, uid: targetUserId } = await params;

    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
    });

    if (!conversation || conversation.type !== 'GROUP') {
      return NextResponse.json({ error: 'Gruppe nicht gefunden' }, { status: 404 });
    }

    // Permission: Admin ODER Moderator dürfen entfernen
    const perm = await checkGroupRole(conversationId, auth.userId, 'MODERATOR');
    if (!perm.ok) {
      return NextResponse.json({ error: perm.error }, { status: perm.status });
    }

    if (targetUserId === auth.userId) {
      return NextResponse.json({ error: 'Verwende /leave um die Gruppe zu verlassen' }, { status: 400 });
    }

    // Check target is member
    const target = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: targetUserId } },
    });

    if (!target || target.leftAt) {
      return NextResponse.json({ error: 'Nutzer ist kein Mitglied' }, { status: 404 });
    }

    // Ziel-Rang-Guard: nur Mitglieder mit STRIKT niedrigerem Rang entfernbar
    // (Moderator → nur MEMBER; Admin → MEMBER+MODERATOR; ein ADMIN ist nie entfernbar).
    if (rankOf(perm.role) <= rankOf(target.role)) {
      return NextResponse.json({ error: 'Keine Berechtigung für dieses Mitglied' }, { status: 403 });
    }

    await prisma.conversationParticipant.update({
      where: { id: target.id },
      data: { leftAt: new Date() },
    });

    // System message
    const removedUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { name: true },
    });

    await prisma.message.create({
      data: {
        conversationId,
        senderId: auth.userId,
        type: 'TEXT',
        content: `${removedUser?.name} wurde entfernt`,
        contentType: 'system',
      },
    });

    const io = (globalThis as any).io;
    if (io) {
      io.to(`user:${targetUserId}`).emit('group:member-removed', { conversationId, userId: targetUserId });
      io.to(`conversation:${conversationId}`).emit('group:updated', { conversationId });
    }

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Mitglied konnte nicht entfernt werden');
  }
}

// PATCH: Change member role
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; uid: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId, uid: targetUserId } = await params;
    const { role } = await request.json();

    if (!['ADMIN', 'MODERATOR', 'MEMBER'].includes(role)) {
      return NextResponse.json({ error: 'Rolle muss ADMIN, MODERATOR oder MEMBER sein' }, { status: 400 });
    }

    // Rollen vergeben/ändern (inkl. Moderator ernennen/absetzen) darf NUR ein Admin.
    const perm = await checkGroupRole(conversationId, auth.userId, 'ADMIN');
    if (!perm.ok) {
      return NextResponse.json({ error: perm.error }, { status: perm.status });
    }

    const target = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: targetUserId } },
    });

    if (!target || target.leftAt) {
      return NextResponse.json({ error: 'Nutzer ist kein Mitglied' }, { status: 404 });
    }

    // Gründer-Schutz: der Gruppen-Gründer bleibt IMMER Admin — auch ein Admin kann ihn
    // nicht degradieren. Die Rolle verliert er nur über /leave (und nur mit weiterem Admin).
    const conv = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { createdBy: true },
    });
    if (conv?.createdBy === targetUserId && role !== 'ADMIN') {
      return NextResponse.json({ error: 'Der Gründer bleibt Admin' }, { status: 403 });
    }

    // Letzter-Admin-Schutz: einen ADMIN nicht degradieren, wenn er der einzige ist.
    if (target.role === 'ADMIN' && role !== 'ADMIN') {
      const adminCount = await prisma.conversationParticipant.count({
        where: { conversationId, leftAt: null, role: 'ADMIN' },
      });
      if (adminCount <= 1) {
        return NextResponse.json({ error: 'Mindestens ein Admin erforderlich' }, { status: 400 });
      }
    }

    await prisma.conversationParticipant.update({
      where: { id: target.id },
      data: { role },
    });

    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { name: true },
    });

    const roleLabel = role === 'ADMIN' ? 'Admin' : role === 'MODERATOR' ? 'Moderator' : 'Mitglied';
    await prisma.message.create({
      data: {
        conversationId,
        senderId: auth.userId,
        type: 'TEXT',
        content: `${targetUser?.name} ist jetzt ${roleLabel}`,
        contentType: 'system',
      },
    });

    const io = (globalThis as any).io;
    if (io) {
      io.to(`conversation:${conversationId}`).emit('group:admin-changed', {
        conversationId, userId: targetUserId, role,
      });
    }

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Rolle konnte nicht geändert werden');
  }
}
