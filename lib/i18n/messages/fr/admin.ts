import type { AdminErrorCode } from '../codes';

// FR abgeleitet aus DE gegen das Glossar (specs/i18n-glossary.md). Register = tu
// (E7). „Ankündigung" = Annonce, „Einladung" = Invitation. Feldnamen (ttlHours,
// userIds) bleiben unübersetzt (§2).
export const admin = {
  ADMIN_UNAUTHORIZED: 'Non autorisé',
  ADMIN_FORBIDDEN: 'Interdit',
  ADMIN_LOGIN_MISSING_FIELDS: 'E-mail et mot de passe requis',
  ADMIN_INVALID_CREDENTIALS: 'Identifiants invalides',
  ADMIN_USER_MISSING_FIELDS: 'Nom, e-mail et mot de passe requis',
  ADMIN_USER_INVALID_EMAIL: 'Adresse e-mail invalide',
  ADMIN_USER_EMAIL_TAKEN: 'E-mail déjà utilisé',
  ADMIN_USER_EMAIL_REGISTERED: 'Cet e-mail est déjà enregistré',
  ADMIN_PASSWORD_INVALID: 'Mot de passe invalide',
  ADMIN_CANNOT_MODIFY_SELF: 'Tu ne peux pas modifier ton propre compte',
  ADMIN_CANNOT_DELETE_SELF: 'Tu ne peux pas supprimer ton propre compte',
  ADMIN_NO_CHANGES: 'Aucune modification fournie',
  ADMIN_USER_NOT_FOUND: 'Utilisateur introuvable',
  ADMIN_INVITE_EMAIL_REQUIRED: 'Une adresse e-mail valide est requise',
  ADMIN_INVITE_USER_EXISTS: 'Un utilisateur avec cet e-mail existe déjà',
  ADMIN_INVITE_ALREADY_OPEN: 'Une invitation en attente existe déjà pour cet e-mail',
  ADMIN_INVITE_NOT_FOUND: 'Invitation introuvable',
  ADMIN_BROADCAST_MISSING_FIELDS: 'Le titre et le texte sont requis',
  ADMIN_BROADCAST_TITLE_TOO_LONG: 'Le titre ne peut pas dépasser {max} caractères',
  ADMIN_BROADCAST_CONTENT_TOO_LONG: 'Le texte ne peut pas dépasser {max} caractères',
  ADMIN_BROADCAST_INVALID_LINK: 'Le lien doit commencer par https://',
  ADMIN_BROADCAST_INVALID_TTL: 'ttlHours doit être supérieur à 0',
  ADMIN_BROADCAST_INVALID_USERIDS: 'userIds doit être un tableau',
  ADMIN_BROADCAST_NOT_FOUND: 'Annonce introuvable',
} satisfies Record<AdminErrorCode, string>;
