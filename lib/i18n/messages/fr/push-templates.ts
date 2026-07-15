import type { PushTemplateKey } from '../codes';

// FR-Übersetzung gegen specs/i18n-glossary.md (Register „tu", E7). Annonce =
// Ankündigung, Invitation = Einladung, Groupe = Gruppe, Message = Nachricht.
// Sentence case (kein Title Case), Guillemets « … » mit normalem Leerzeichen.
export const pushTemplates = {
  new_message: 'Nouveau message',
  announcement: 'Annonce',
  group_invite_title: 'Invitation au groupe',
  group_invite_body: '{inviterName} t’a invité·e dans « {groupName} »',
} satisfies Record<PushTemplateKey, string>;
