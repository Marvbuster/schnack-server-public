import type { GameErrorCode } from '../codes';

// FR abgeleitet aus DE, Register „tu" (specs/i18n-glossary.md §1/E7).
// Backgammon-Fachbegriffe gem. §5: Verdopplungswürfel = videau, Zug = coup,
// Würfeln = lancer les dés. Feldnamen (gameType, inviteMessageId) unübersetzt (§2).
export const games = {
  GAME_ALREADY_ACTIVE: 'Une partie est déjà en cours dans cette discussion',
  GAME_NO_ACCESS: 'Aucun accès',
  GAME_INVITE_MESSAGE_REQUIRED: 'inviteMessageId manquant',
  GAME_INVALID_TYPE: 'gameType invalide',
  GAME_INVITE_NOT_FOUND: "Message d'invitation introuvable",
  GAME_NOT_ACTIVE: 'Aucune partie active',
  GAME_NOT_PARTICIPANT: 'Tu ne participes pas à cette partie',
  GAME_NOT_YOUR_TURN: "Ce n'est pas ton tour",
  GAME_PASS_NOT_ALLOWED: 'Impossible de passer — des coups valides sont disponibles',
  GAME_MOVE_COORDS_REQUIRED: 'Coordonnées du coup manquantes',
  GAME_INVALID_MOVE: 'Coup invalide',
  GAME_RUN_ALREADY_SUBMITTED: 'Manche déjà soumise',
  GAME_INVALID_MOVE_LOG: 'Journal de coups invalide',
  GAME_UNKNOWN_ACTION: 'Action inconnue',
  GAME_DOUBLE_BEFORE_ROLL: 'Double uniquement avant de lancer les dés',
  GAME_NO_CUBE_OWNERSHIP: 'Tu ne possèdes pas le videau',
  GAME_NO_DOUBLE_PENDING: 'Aucun double en attente',
  GAME_OWN_DOUBLE: 'Ton propre double',
  GAME_NOT_ROLL_PHASE: 'Pas dans la phase de lancer',
  GAME_NOT_MOVE_PHASE: 'Pas dans la phase de déplacement',
  GAME_MOVES_REMAINING: 'Il reste des coups valides',
  GAME_NOTHING_TO_RESET: 'Rien à réinitialiser',
  GAME_NO_MOVE_TO_RESET: 'Aucun coup à annuler',
} satisfies Record<GameErrorCode, string>;
