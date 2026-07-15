import type { AuthErrorCode } from '../codes';

// FR — abgeleitete Übersetzung (specs/i18n-glossary.md §1: informell, "tu", nie "vous").
export const auth = {
  AUTH_UNAUTHORIZED: 'Non autorisé',
  AUTH_INVALID_CREDENTIALS: 'Identifiants invalides',
  AUTH_MISSING_CREDENTIALS: 'E-mail et mot de passe requis',
  AUTH_USER_NOT_FOUND: 'Utilisateur introuvable',
  AUTH_REFRESH_TOKEN_REQUIRED: 'Jeton d’actualisation requis',
  AUTH_REFRESH_TOKEN_INVALID: 'Jeton d’actualisation invalide ou expiré',
  AUTH_ACCOUNT_DISABLED: 'Compte désactivé',
  INVITE_ONLY: 'Inscription sur invitation uniquement',
} satisfies Record<AuthErrorCode, string>;
