import type { MediaErrorCode } from '../codes';

// EN abgeleitet aus DE gegen das Glossar (specs/i18n-glossary.md). Feldnamen
// bleiben unübersetzt (§2). Register: neutral-informell, Imperative (§1).
export const media = {
  MEDIA_ACCESS_DENIED: 'Access denied',
  MEDIA_NOT_FOUND: 'Media not found',
  MEDIA_CONVERSATION_ID_REQUIRED: 'conversationId required',
  MEDIA_NO_FILES: 'At least one file is required',
  MEDIA_TOO_MANY_FILES: 'Maximum {max} files',
  MEDIA_FILE_TOO_LARGE: 'File too large (max {max}MB)',
  MEDIA_VIDEO_INVALID_REQUEST: 'file and conversationId required',
  MEDIA_FILE_INVALID_REQUEST: 'file, conversationId, fileName and mimeType required',
  MEDIA_VIDEO_TOO_LARGE: 'Video too large (max {max}MB)',
  MEDIA_INVALID_VIDEO_TYPE: 'Only video files are allowed',
  MEDIA_VIDEO_TOO_LONG: 'Video too long (max {max} minutes)',
} satisfies Record<MediaErrorCode, string>;
