import type { PushErrorCode } from '../codes';

export const push = {
  PUSH_INVALID_REQUEST: 'token et platform requis',
  PUSH_INVALID_PLATFORM: 'platform doit être "ios" ou "android"',
} satisfies Record<PushErrorCode, string>;
