import type { ConversationsErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Texte glossar-konform
// (specs/i18n-glossary.md §6: knapp, sachlich, "du" nur wo der Nutzer adressiert wird).
// Deckt CONV_ (Konversationen), MSG_ (Nachrichten) und GROUP_ (Gruppen-Verwaltung).
export const conversations = {
  // CONV_ — Konversationen (1:1 + Gruppen-Basics)
  CONV_FORBIDDEN: 'Kein Zugriff',
  CONV_NOT_FOUND: 'Konversation nicht gefunden',
  CONV_SELF_NOT_ALLOWED: 'Kann keine Konversation mit sich selbst erstellen',
  CONV_INVALID_REQUEST: 'Ungültige Anfrage',

  // MSG_ — Nachrichten (Senden/Bearbeiten/Löschen/Reaktionen)
  MSG_NOT_FOUND: 'Nachricht nicht gefunden',
  MSG_EDIT_FORBIDDEN: 'Nur der Absender kann Nachrichten bearbeiten',
  MSG_DELETE_FORBIDDEN: 'Nur der Absender kann Nachrichten löschen',
  MSG_EDIT_WINDOW_EXPIRED: 'Bearbeitungszeitraum abgelaufen',
  MSG_NOT_EDITABLE: 'Nachricht kann nicht bearbeitet werden',
  MSG_NOT_REACTABLE: 'Auf diese Nachricht kann nicht reagiert werden',
  MSG_INVALID_EMOJI: 'emoji muss ein einzelnes Emoji sein',
  // Technischer Feldname bleibt unübersetzt (specs/i18n-glossary.md §2).
  MSG_INVALID_IDENTITY_KEY: 'senderIdentityKey muss ein Base64-kodierter 32-Byte-Pubkey sein',
  MSG_INVALID_REQUEST: 'Ungültige Anfrage',

  // GROUP_ — Gruppen-Verwaltung
  GROUP_NOT_FOUND: 'Gruppe nicht gefunden',
  GROUP_NOT_MEMBER: 'Du bist kein Mitglied dieser Gruppe',
  GROUP_FORBIDDEN: 'Keine Berechtigung für diese Aktion',
  GROUP_INSUFFICIENT_RANK: 'Keine Berechtigung für dieses Mitglied',
  GROUP_TARGET_NOT_MEMBER: 'Nutzer ist kein Mitglied',
  GROUP_INVALID_ROLE: 'Rolle muss ADMIN, MODERATOR oder MEMBER sein',
  GROUP_FOUNDER_STAYS_ADMIN: 'Der Gründer bleibt Admin',
  GROUP_LAST_ADMIN: 'Mindestens ein Admin erforderlich',
  GROUP_ASSIGN_ADMIN_FIRST: 'Bestimme zuerst einen anderen Admin, bevor du die Gruppe verlässt.',
  GROUP_USE_LEAVE: 'Verwende /leave um die Gruppe zu verlassen',
  GROUP_NAME_REQUIRED: 'Gruppenname erforderlich',
  GROUP_TOO_MANY_PARTICIPANTS: 'Maximal {max} Teilnehmer pro Gruppe',
  GROUP_INVALID_REQUEST: 'Ungültige Anfrage',
  GROUP_LEAVE_FIRST: 'Verlasse die Gruppe zuerst',
  GROUP_AVATAR_NOT_FOUND: 'Kein Avatar vorhanden',
  GROUP_AVATAR_FILE_REQUIRED: 'Datei erforderlich',
  GROUP_AVATAR_INVALID_TYPE: 'Nur Bilddateien erlaubt',
  GROUP_AVATAR_TOO_LARGE: 'Datei zu groß (max 10 MB)',
  GROUP_INVITE_NOT_FOUND: 'Einladung nicht gefunden',
  GROUP_INVITE_INVALID_FOR_HISTORY: 'Ungültige Einladung für History-Sharing',
} satisfies Record<ConversationsErrorCode, string>;
