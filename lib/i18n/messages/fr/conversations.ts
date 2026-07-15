import type { ConversationsErrorCode } from '../codes';

// FR — abgeleitete Übersetzung (specs/i18n-glossary.md §1: informell, "tu", nie "vous";
// Chat/Konversation → « Discussion », §3).
export const conversations = {
  // CONV_
  CONV_FORBIDDEN: 'Accès refusé',
  CONV_NOT_FOUND: 'Discussion introuvable',
  CONV_SELF_NOT_ALLOWED: 'Tu ne peux pas démarrer une discussion avec toi-même',
  CONV_INVALID_REQUEST: 'Requête invalide',

  // MSG_
  MSG_NOT_FOUND: 'Message introuvable',
  MSG_EDIT_FORBIDDEN: 'Seul l’expéditeur peut modifier ses messages',
  MSG_DELETE_FORBIDDEN: 'Seul l’expéditeur peut supprimer ses messages',
  MSG_EDIT_WINDOW_EXPIRED: 'Le délai de modification est écoulé',
  MSG_NOT_EDITABLE: 'Ce message ne peut pas être modifié',
  MSG_NOT_REACTABLE: 'Impossible de réagir à ce message',
  MSG_INVALID_EMOJI: 'L’emoji doit être un seul emoji',
  MSG_INVALID_IDENTITY_KEY: 'senderIdentityKey doit être une clé publique de 32 octets encodée en Base64',
  MSG_INVALID_REQUEST: 'Requête invalide',

  // GROUP_
  GROUP_NOT_FOUND: 'Groupe introuvable',
  GROUP_NOT_MEMBER: 'Tu n’es pas membre de ce groupe',
  GROUP_FORBIDDEN: 'Tu n’as pas la permission pour cette action',
  GROUP_INSUFFICIENT_RANK: 'Tu n’as pas la permission pour ce membre',
  GROUP_TARGET_NOT_MEMBER: 'L’utilisateur n’est pas membre',
  GROUP_INVALID_ROLE: 'Le rôle doit être ADMIN, MODERATOR ou MEMBER',
  GROUP_FOUNDER_STAYS_ADMIN: 'Le fondateur reste admin',
  GROUP_LAST_ADMIN: 'Au moins un admin est requis',
  GROUP_ASSIGN_ADMIN_FIRST: 'Désigne d’abord un autre admin avant de quitter le groupe.',
  GROUP_USE_LEAVE: 'Utilise /leave pour quitter le groupe',
  GROUP_NAME_REQUIRED: 'Le nom du groupe est requis',
  GROUP_TOO_MANY_PARTICIPANTS: 'Maximum {max} participants par groupe',
  GROUP_INVALID_REQUEST: 'Requête invalide',
  GROUP_LEAVE_FIRST: 'Quitte d’abord le groupe',
  GROUP_AVATAR_NOT_FOUND: 'Aucun avatar défini',
  GROUP_AVATAR_FILE_REQUIRED: 'Un fichier est requis',
  GROUP_AVATAR_INVALID_TYPE: 'Seuls les fichiers image sont autorisés',
  GROUP_AVATAR_TOO_LARGE: 'Fichier trop volumineux (max 10 Mo)',
  GROUP_INVITE_NOT_FOUND: 'Invitation introuvable',
  GROUP_INVITE_INVALID_FOR_HISTORY: 'Invitation invalide pour le partage de l’historique',
} satisfies Record<ConversationsErrorCode, string>;
