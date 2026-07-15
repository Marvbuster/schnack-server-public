import type { PushErrorCode } from '../codes';

export const push = {
  PUSH_INVALID_REQUEST: 'token and platform required',
  PUSH_INVALID_PLATFORM: 'platform must be "ios" or "android"',
} satisfies Record<PushErrorCode, string>;
