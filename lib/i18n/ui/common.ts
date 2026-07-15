// `common.*`-Startmenge für die Web-UI-Surfaces des Servers (Landingpage + Admin).
//
// Quelle: specs/i18n-keys.md §5 (fertig DE/EN/FR, glossar-verbindlich
// specs/i18n-glossary.md §4). Nach Stage 1 für Fan-out-Agents READ-ONLY —
// Zusatzbedarf läuft über eine todo-Notiz + Dedupe im Sweep, nie ad hoc erweitert.
//
// Bewusst identisch zu den `common.*`-Keys der Client-Plattformen (iOS/Android/
// Web-Messenger): gleicher Key ⇒ gleiche Übersetzung (specs/i18n-keys.md §1).

import type { Locale } from '../locale';

export const COMMON_KEYS = [
  'common.cancel',
  'common.ok',
  'common.save',
  'common.delete',
  'common.remove',
  'common.back',
  'common.done',
  'common.continue',
  'common.close',
  'common.edit',
  'common.send',
  'common.retry',
  'common.copy',
  'common.share',
  'common.search',
  'common.error',
  'common.loading',
  'common.yes',
  'common.no',
  'common.on',
  'common.off',
] as const;

export type CommonKey = (typeof COMMON_KEYS)[number];

export const commonMessages = {
  de: {
    'common.cancel': 'Abbrechen',
    'common.ok': 'OK',
    'common.save': 'Speichern',
    'common.delete': 'Löschen',
    'common.remove': 'Entfernen',
    'common.back': 'Zurück',
    'common.done': 'Fertig',
    'common.continue': 'Weiter',
    'common.close': 'Schließen',
    'common.edit': 'Bearbeiten',
    'common.send': 'Senden',
    'common.retry': 'Erneut versuchen',
    'common.copy': 'Kopieren',
    'common.share': 'Teilen',
    'common.search': 'Suchen',
    'common.error': 'Fehler',
    'common.loading': 'Lädt …',
    'common.yes': 'Ja',
    'common.no': 'Nein',
    'common.on': 'An',
    'common.off': 'Aus',
  },
  en: {
    'common.cancel': 'Cancel',
    'common.ok': 'OK',
    'common.save': 'Save',
    'common.delete': 'Delete',
    'common.remove': 'Remove',
    'common.back': 'Back',
    'common.done': 'Done',
    'common.continue': 'Continue',
    'common.close': 'Close',
    'common.edit': 'Edit',
    'common.send': 'Send',
    'common.retry': 'Try again',
    'common.copy': 'Copy',
    'common.share': 'Share',
    'common.search': 'Search',
    'common.error': 'Error',
    'common.loading': 'Loading…',
    'common.yes': 'Yes',
    'common.no': 'No',
    'common.on': 'On',
    'common.off': 'Off',
  },
  fr: {
    'common.cancel': 'Annuler',
    'common.ok': 'OK',
    'common.save': 'Enregistrer',
    'common.delete': 'Supprimer',
    'common.remove': 'Retirer',
    'common.back': 'Retour',
    'common.done': 'OK',
    'common.continue': 'Continuer',
    'common.close': 'Fermer',
    'common.edit': 'Modifier',
    'common.send': 'Envoyer',
    'common.retry': 'Réessayer',
    'common.copy': 'Copier',
    'common.share': 'Partager',
    'common.search': 'Rechercher',
    'common.error': 'Erreur',
    'common.loading': 'Chargement…',
    'common.yes': 'Oui',
    'common.no': 'Non',
    'common.on': 'Activé',
    'common.off': 'Désactivé',
  },
} satisfies Record<Locale, Record<CommonKey, string>>;
