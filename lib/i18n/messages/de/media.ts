import type { MediaErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Feld-Validierungstexte bleiben
// nüchtern mit unübersetzten Feldnamen (specs/i18n-glossary.md §2/§6).
// {max} = kanonischer Interpolations-Arg-Name (specs/i18n-keys.md §4).
export const media = {
  MEDIA_ACCESS_DENIED: 'Kein Zugriff',
  MEDIA_NOT_FOUND: 'Medium nicht gefunden',
  MEDIA_CONVERSATION_ID_REQUIRED: 'conversationId erforderlich',
  MEDIA_NO_FILES: 'Mindestens eine Datei erforderlich',
  MEDIA_TOO_MANY_FILES: 'Maximal {max} Dateien',
  MEDIA_FILE_TOO_LARGE: 'Datei zu groß (max {max}MB)',
  MEDIA_VIDEO_INVALID_REQUEST: 'file und conversationId erforderlich',
  MEDIA_FILE_INVALID_REQUEST: 'file, conversationId, fileName und mimeType erforderlich',
  MEDIA_VIDEO_TOO_LARGE: 'Video zu groß (max {max}MB)',
  MEDIA_INVALID_VIDEO_TYPE: 'Nur Videodateien erlaubt',
  MEDIA_VIDEO_TOO_LONG: 'Video zu lang (max {max} Minuten)',
} satisfies Record<MediaErrorCode, string>;
