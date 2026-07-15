import type { MediaErrorCode } from '../codes';

// FR abgeleitet aus DE gegen das Glossar (specs/i18n-glossary.md). Register = tu
// (E7), Imperative 2. Person Singular. Feldnamen unübersetzt (§2). „Mo" =
// französische Abkürzung für Megabyte.
export const media = {
  MEDIA_ACCESS_DENIED: 'Accès refusé',
  MEDIA_NOT_FOUND: 'Média introuvable',
  MEDIA_CONVERSATION_ID_REQUIRED: 'conversationId requis',
  MEDIA_NO_FILES: 'Au moins un fichier est requis',
  MEDIA_TOO_MANY_FILES: 'Maximum {max} fichiers',
  MEDIA_FILE_TOO_LARGE: 'Fichier trop volumineux (max {max} Mo)',
  MEDIA_VIDEO_INVALID_REQUEST: 'file et conversationId requis',
  MEDIA_FILE_INVALID_REQUEST: 'file, conversationId, fileName et mimeType requis',
  MEDIA_VIDEO_TOO_LARGE: 'Vidéo trop volumineuse (max {max} Mo)',
  MEDIA_INVALID_VIDEO_TYPE: 'Seuls les fichiers vidéo sont autorisés',
  MEDIA_VIDEO_TOO_LONG: 'Vidéo trop longue (max {max} minutes)',
} satisfies Record<MediaErrorCode, string>;
