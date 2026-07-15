import type { InviteErrorCode } from '../codes';

// FR abgeleitet aus DE, Register „tu" (specs/i18n-glossary.md §1/E7, §3 Invitation).
export const invites = {
  INVITE_NOT_FOUND: 'Invitation introuvable',
  INVITE_ALREADY_USED: 'L’invitation a déjà été utilisée',
  INVITE_EXPIRED: 'L’invitation a expiré',
  INVITE_REGISTRATION_FIELDS_REQUIRED: 'Nom, mot de passe et confirmation du mot de passe requis',
  INVITE_PASSWORD_MISMATCH: 'Les mots de passe ne correspondent pas',
  INVITE_PASSWORD_INVALID: 'Mot de passe invalide',
  INVITE_USER_EXISTS: 'L’utilisateur existe déjà',
  INVITE_NOT_OPEN: 'L’invitation n’est plus ouverte',
} satisfies Record<InviteErrorCode, string>;
