import type { ConversationsErrorCode } from '../codes';

// EN — abgeleitete Übersetzung (specs/i18n-glossary.md §1: neutral-informell, "you").
export const conversations = {
  // CONV_
  CONV_FORBIDDEN: 'No access',
  CONV_NOT_FOUND: 'Conversation not found',
  CONV_SELF_NOT_ALLOWED: 'You can’t start a conversation with yourself',
  CONV_INVALID_REQUEST: 'Invalid request',

  // MSG_
  MSG_NOT_FOUND: 'Message not found',
  MSG_EDIT_FORBIDDEN: 'Only the sender can edit messages',
  MSG_DELETE_FORBIDDEN: 'Only the sender can delete messages',
  MSG_EDIT_WINDOW_EXPIRED: 'The editing window has expired',
  MSG_NOT_EDITABLE: 'This message can’t be edited',
  MSG_NOT_REACTABLE: 'You can’t react to this message',
  MSG_INVALID_EMOJI: 'Emoji must be a single emoji',
  MSG_INVALID_IDENTITY_KEY: 'senderIdentityKey must be a Base64-encoded 32-byte public key',
  MSG_INVALID_REQUEST: 'Invalid request',

  // GROUP_
  GROUP_NOT_FOUND: 'Group not found',
  GROUP_NOT_MEMBER: 'You’re not a member of this group',
  GROUP_FORBIDDEN: 'You don’t have permission for this action',
  GROUP_INSUFFICIENT_RANK: 'You don’t have permission for this member',
  GROUP_TARGET_NOT_MEMBER: 'User is not a member',
  GROUP_INVALID_ROLE: 'Role must be ADMIN, MODERATOR or MEMBER',
  GROUP_FOUNDER_STAYS_ADMIN: 'The founder stays admin',
  GROUP_LAST_ADMIN: 'At least one admin is required',
  GROUP_ASSIGN_ADMIN_FIRST: 'Assign another admin before you leave the group.',
  GROUP_USE_LEAVE: 'Use /leave to leave the group',
  GROUP_NAME_REQUIRED: 'Group name is required',
  GROUP_TOO_MANY_PARTICIPANTS: 'Maximum {max} participants per group',
  GROUP_INVALID_REQUEST: 'Invalid request',
  GROUP_LEAVE_FIRST: 'Leave the group first',
  GROUP_AVATAR_NOT_FOUND: 'No avatar set',
  GROUP_AVATAR_FILE_REQUIRED: 'File is required',
  GROUP_AVATAR_INVALID_TYPE: 'Only image files are allowed',
  GROUP_AVATAR_TOO_LARGE: 'File too large (max 10 MB)',
  GROUP_INVITE_NOT_FOUND: 'Invite not found',
  GROUP_INVITE_INVALID_FOR_HISTORY: 'Invalid invite for history sharing',
} satisfies Record<ConversationsErrorCode, string>;
