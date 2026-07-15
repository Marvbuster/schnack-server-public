import type { AccountErrorCode } from '../codes';

// FR abgeleitet aus DE, Register „tu" (specs/i18n-glossary.md §1/E7).
// E-Mail mit Bindestrich, Mo statt MB (§4).
export const account = {
  ACCOUNT_NAME_REQUIRED: 'Le nom ne peut pas être vide',
  ACCOUNT_USER_NOT_FOUND: 'Utilisateur introuvable',
  ACCOUNT_ALREADY_DELETED: 'Compte déjà supprimé',
  ACCOUNT_CURRENT_PASSWORD_WRONG: 'Le mot de passe actuel est incorrect',
  ACCOUNT_PASSWORD_INVALID: 'Mot de passe invalide',
  ACCOUNT_PASSWORD_UNCHANGED: 'Le nouveau mot de passe doit être différent de l’ancien',
  ACCOUNT_EMAIL_INVALID: 'Adresse e-mail invalide',
  ACCOUNT_EMAIL_UNCHANGED: 'C’est déjà ton adresse e-mail',
  ACCOUNT_EMAIL_TAKEN: 'Cette adresse e-mail est déjà utilisée',
  ACCOUNT_AVATAR_FILE_REQUIRED: 'Fichier requis',
  ACCOUNT_AVATAR_TOO_LARGE: 'Fichier trop volumineux (max 10 Mo)',
  ACCOUNT_AVATAR_INVALID_TYPE: 'Seuls les fichiers image sont autorisés',
  ACCOUNT_AVATAR_ACCESS_DENIED: 'Accès refusé',
  ACCOUNT_AVATAR_NOT_FOUND: 'Aucun avatar disponible',
  ACCOUNT_AVATAR_INVALID_KEY: 'Clé d’avatar invalide',
} satisfies Record<AccountErrorCode, string>;
