import type { PushTemplateKey } from '../codes';

// EN-Übersetzung gegen specs/i18n-glossary.md (Register „you", Sentence case,
// Nachricht=Message, Ankündigung=Announcement, Gruppe=Group, Einladung=Invite).
export const pushTemplates = {
  new_message: 'New message',
  announcement: 'Announcement',
  group_invite_title: 'Group invite',
  group_invite_body: "{inviterName} invited you to '{groupName}'",
} satisfies Record<PushTemplateKey, string>;
