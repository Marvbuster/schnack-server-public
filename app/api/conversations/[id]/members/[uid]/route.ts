import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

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

    const requester = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!requester || requester.leftAt || requester.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Nur Admins können Mitglieder entfernen' }, { status: 403 });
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

    if (!['ADMIN', 'MEMBER'].includes(role)) {
      return NextResponse.json({ error: 'Rolle muss ADMIN oder MEMBER sein' }, { status: 400 });
    }

    const requester = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!requester || requester.leftAt || requester.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Nur Admins können Rollen ändern' }, { status: 403 });
    }

    const target = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: targetUserId } },
    });

    if (!target || target.leftAt) {
      return NextResponse.json({ error: 'Nutzer ist kein Mitglied' }, { status: 404 });
    }

    await prisma.conversationParticipant.update({
      where: { id: target.id },
      data: { role },
    });

    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { name: true },
    });

    await prisma.message.create({
      data: {
        conversationId,
        senderId: auth.userId,
        type: 'TEXT',
        content: `${targetUser?.name} ist jetzt ${role === 'ADMIN' ? 'Admin' : 'Mitglied'}`,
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
