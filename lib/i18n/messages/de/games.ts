import type { GameErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Texte glossar-konform
// (specs/i18n-glossary.md §5 Backgammon-Fachterminologie, §6 Server-Fehlertexte:
// knapp, sachlich). Feldnamen (gameType, inviteMessageId) bleiben unübersetzt (§2).
export const games = {
  GAME_ALREADY_ACTIVE: 'In diesem Chat läuft bereits ein Spiel',
  GAME_NO_ACCESS: 'Kein Zugriff',
  GAME_INVITE_MESSAGE_REQUIRED: 'inviteMessageId fehlt',
  GAME_INVALID_TYPE: 'Ungültiger gameType',
  GAME_INVITE_NOT_FOUND: 'Invite-Message nicht gefunden',
  GAME_NOT_ACTIVE: 'Kein aktives Spiel',
  GAME_NOT_PARTICIPANT: 'Kein Spielteilnehmer',
  GAME_NOT_YOUR_TURN: 'Nicht am Zug',
  GAME_PASS_NOT_ALLOWED: 'Passen nicht erlaubt — gültige Züge vorhanden',
  GAME_MOVE_COORDS_REQUIRED: 'Zug-Koordinaten fehlen',
  GAME_INVALID_MOVE: 'Ungültiger Zug',
  GAME_RUN_ALREADY_SUBMITTED: 'Run bereits eingetragen',
  GAME_INVALID_MOVE_LOG: 'Ungültiges Move-Log',
  GAME_UNKNOWN_ACTION: 'Unbekannte Aktion',
  GAME_DOUBLE_BEFORE_ROLL: 'Verdopplung nur vor dem Würfeln',
  GAME_NO_CUBE_OWNERSHIP: 'Kein Cube-Besitz',
  GAME_NO_DOUBLE_PENDING: 'Keine Verdopplung offen',
  GAME_OWN_DOUBLE: 'Eigene Verdopplung',
  GAME_NOT_ROLL_PHASE: 'Nicht in der Würfel-Phase',
  GAME_NOT_MOVE_PHASE: 'Nicht in der Zug-Phase',
  GAME_MOVES_REMAINING: 'Noch gültige Züge vorhanden',
  GAME_NOTHING_TO_RESET: 'Nichts zum Zurücksetzen',
  GAME_NO_MOVE_TO_RESET: 'Kein Zug zum Zurücksetzen',
} satisfies Record<GameErrorCode, string>;
