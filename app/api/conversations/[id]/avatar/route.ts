import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { uploadToS3, getSignedDownloadUrl } from '@/lib/upload/s3';
import { checkGroupRole } from '@/lib/group-permissions';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';

const MAX_SIZE = 10 * 1024 * 1024;

/**
 * POST /api/conversations/[id]/avatar
 *
 * Gruppen-Avatar hochladen UND setzen (in einem Schritt) — kein Folge-PATCH nötig.
 * Spiegelt den User-Avatar-Flow (POST /api/users/me/avatar), schreibt aber
 * conversation.avatarUrl statt user.avatarUrl (CLOBBER-VERBOT, siehe specs/group-avatar.md §0).
 *
 * Plaintext (bewusst): Avatare sind Gruppen-Metadaten, NICHT E2E-verschlüsselt.
 * Key-Präfix zwingend `avatars/groups/{conversationId}/` — NIE `avatars/{userId}/`,
 * sonst taucht das Bild in der persönlichen Galerie (?list=true) auf.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: conversationId } = await params;

    // Gruppe muss existieren und Typ GROUP sein.
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
    });
    if (!conversation || conversation.type !== 'GROUP') {
      return apiError(request, 'GROUP_NOT_FOUND', 404);
    }

    // Setzen darf MODERATOR+ (Parität mit PATCH-Info-Edit). Server ist Autorität.
    const perm = await checkGroupRole(conversationId, auth.userId, 'MODERATOR');
    if (!perm.ok) {
      return apiError(request, perm.code, perm.status);
    }

    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return apiError(request, 'GROUP_AVATAR_FILE_REQUIRED', 400);
    }

    if (!file.type.startsWith('image/')) {
      return apiError(request, 'GROUP_AVATAR_INVALID_TYPE', 400);
    }

    if (file.size > MAX_SIZE) {
      return apiError(request, 'GROUP_AVATAR_TOO_LARGE', 413);
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const avatarId = uuidv4();

    const processed = await sharp(buffer)
      .resize(400, 400, { fit: 'cover' })
      .webp({ quality: 80 })
      .toBuffer();

    const key = `avatars/groups/${conversationId}/${avatarId}.webp`;
    await uploadToS3(key, processed, 'image/webp');

    // WICHTIG: conversation.update — NIEMALS user.update.
    const updated = await prisma.conversation.update({
      where: { id: conversationId },
      data: { avatarUrl: key },
    });

    const io = (globalThis as any).io;
    if (io) {
      io.to(`conversation:${conversationId}`).emit('group:updated', {
        conversationId,
        name: updated.name,
        description: updated.description,
        avatarUrl: updated.avatarUrl,
      });
    }

    return NextResponse.json({ data: { avatarUrl: key } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Gruppen-Avatar-Upload fehlgeschlagen');
  }
}

/**
 * GET /api/conversations/[id]/avatar
 *
 * Löst den rohen S3-Key (conversation.avatarUrl) in eine kurzlebige signierte
 * Download-URL auf — der Anzeige-Resolver, den iOS (AvatarImageLoader) und Android
 * (AvatarKeyResolver) für Gruppen-Avatare aufrufen. Response-Shape identisch zum
 * User-Avatar-GET: { data: { url, expiresIn } }.
 *
 * Nur aktive Mitglieder dürfen auflösen (Membership-Check).
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: conversationId } = await params;

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });
    if (!participant || participant.leftAt) {
      return apiError(request, 'CONV_FORBIDDEN', 403);
    }

    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { avatarUrl: true },
    });
    if (!conversation?.avatarUrl) {
      return apiError(request, 'GROUP_AVATAR_NOT_FOUND', 404);
    }

    const url = await getSignedDownloadUrl(conversation.avatarUrl);
    return NextResponse.json({ data: { url, expiresIn: 3600 } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Gruppen-Avatar konnte nicht geladen werden');
  }
}
