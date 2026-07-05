import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError, isValidIdentityKey } from '@/lib/route-utils';
import { checkGroupRole } from '@/lib/group-permissions';

interface ShareItem {
  messageId: string;
  content: string;
  encMediaKey?: string;
  // Encryptor-Pubkey dieser Row = Identity-Pubkey des SHARERS (specs/e2e-multidevice-history.md §3.1).
  // Der Empfänger entschlüsselt geteilte Fremd-History via ECDH(joinerPriv, sharerPub).
  senderIdentityKey?: string;
}

// POST /api/conversations/[id]/history-share — Re-Encrypt-Annahme (Spec §2).
// Der Server bleibt BLIND: er nimmt nur fertige Ciphertext-Kopien (MessageRecipient)
// an und validiert Metadaten. Der Re-Encrypt läuft auf dem Einlader-Gerät.
//
// Härtung (K.O.-Kriterien): Caller muss aktives Mitglied UND `invitedBy` des Invites
// sein; Invite ACCEPTED + historyShare != NONE + invitedUserId == forUserId; forUserId
// aktives Mitglied; nur eigene Conversation-Messages mit createdAt < joinedAt (kein
// Zukunfts-Bypass); vorhandene Kopien werden nicht überschrieben (skipDuplicates).
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;
    const body = await request.json();

    const inviteId: unknown = body.inviteId;
    const forUserId: unknown = body.forUserId;
    const done: boolean = body.done === true;
    if (typeof inviteId !== 'string' || typeof forUserId !== 'string') {
      return NextResponse.json({ error: 'inviteId und forUserId erforderlich' }, { status: 400 });
    }

    // items 0–200; leerer Batch (`items: []`) NUR mit `done: true` erlaubt
    // (Finalisierungs-Batch: nichts Teilbares / letzter Batch schließt nur ab).
    if (!Array.isArray(body.items) || body.items.length > 200) {
      return NextResponse.json({ error: 'items muss 0–200 Einträge haben' }, { status: 400 });
    }
    if (body.items.length === 0 && !done) {
      return NextResponse.json({ error: 'Leerer Batch nur mit done:true erlaubt' }, { status: 400 });
    }
    // Jedes Item muss ein Objekt mit string-`messageId`/`content` sein — malformte
    // Items (null, fehlende/falsch typisierte Felder) → 400 statt TypeError/500.
    for (const it of body.items) {
      if (
        !it ||
        typeof it !== 'object' ||
        typeof (it as { messageId?: unknown }).messageId !== 'string' ||
        typeof (it as { content?: unknown }).content !== 'string'
      ) {
        return NextResponse.json({ error: 'Ungültiges item (messageId/content erforderlich)' }, { status: 400 });
      }
    }
    const items: ShareItem[] = body.items;

    // Caller muss aktives Mitglied sein.
    const perm = await checkGroupRole(conversationId, auth.userId, 'MEMBER');
    if (!perm.ok) {
      return NextResponse.json({ error: perm.error }, { status: perm.status });
    }

    const invite = await prisma.groupInvite.findUnique({ where: { id: inviteId } });
    // Fremder/unpassender Invite → 404 (nicht ausplaudern).
    if (!invite || invite.conversationId !== conversationId) {
      return NextResponse.json({ error: 'Einladung nicht gefunden' }, { status: 404 });
    }
    // Nur der Einlader darf für diesen Invite teilen (fremder Caller).
    if (invite.invitedBy !== auth.userId) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }
    // Invite muss angenommen sein, History-Sharing gewünscht, Ziel korrekt.
    if (
      invite.status !== 'ACCEPTED' ||
      invite.historyShare === 'NONE' ||
      invite.invitedUserId !== forUserId
    ) {
      return NextResponse.json({ error: 'Ungültige Einladung für History-Sharing' }, { status: 400 });
    }

    // forUserId muss aktives Mitglied sein → joinedAt als Historie-Grenze.
    const target = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: forUserId } },
    });
    if (!target || target.leftAt) {
      return NextResponse.json({ error: 'Zielnutzer ist kein Mitglied' }, { status: 400 });
    }
    const joinedAt = target.joinedAt;

    // Nur echte Historie: messageIds DIESER Conversation mit createdAt < joinedAt.
    // Alles andere (fremde Conversation, createdAt >= joinedAt) wird verworfen.
    const requestedIds = [...new Set(items.map((it) => it.messageId).filter((id) => typeof id === 'string'))];
    const allowed = requestedIds.length
      ? await prisma.message.findMany({
          where: { id: { in: requestedIds }, conversationId, createdAt: { lt: joinedAt } },
          select: { id: true },
        })
      : [];
    const allowedIds = new Set(allowed.map((m) => m.id));

    // Format-Guard: senderIdentityKey (falls gesetzt) muss ein valider 32B-Base64-Pubkey sein.
    if (items.some((it) => it.senderIdentityKey != null && !isValidIdentityKey(it.senderIdentityKey))) {
      return NextResponse.json(
        { error: 'senderIdentityKey muss ein Base64-kodierter 32-Byte-Pubkey sein' },
        { status: 400 }
      );
    }

    const rows = items
      .filter((it) => allowedIds.has(it.messageId) && typeof it.content === 'string' && it.content.length > 0)
      .map((it) => ({
        messageId: it.messageId,
        recipientId: forUserId,
        content: it.content,
        encMediaKey: typeof it.encMediaKey === 'string' ? it.encMediaKey : null,
        // Sharer-Pubkey → Empfänger nutzt ihn statt der Original-Sender-Pubkey (specs §3.1).
        senderIdentityKey: typeof it.senderIdentityKey === 'string' ? it.senderIdentityKey : null,
      }));

    // Vorhandene Kopien nicht überschreiben (unique [messageId, recipientId]).
    const result = rows.length
      ? await prisma.messageRecipient.createMany({ data: rows, skipDuplicates: true })
      : { count: 0 };

    // Letzter Batch → Re-Encrypt für diesen Nutzer abgeschlossen.
    if (done) {
      await prisma.groupInvite.update({
        where: { id: inviteId },
        data: { historySharedAt: new Date() },
      });
    }

    return NextResponse.json({ data: { added: result.count } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'History-Sharing fehlgeschlagen');
  }
}
