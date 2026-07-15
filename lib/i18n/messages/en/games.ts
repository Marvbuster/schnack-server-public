import type { GameErrorCode } from '../codes';

// EN abgeleitet aus DE (specs/i18n-glossary.md §1 „you", §5 Backgammon-Begriffe).
// Feldnamen (gameType, inviteMessageId) bleiben unübersetzt (§2).
export const games = {
  GAME_ALREADY_ACTIVE: 'A game is already running in this chat',
  GAME_NO_ACCESS: 'No access',
  GAME_INVITE_MESSAGE_REQUIRED: 'inviteMessageId missing',
  GAME_INVALID_TYPE: 'Invalid gameType',
  GAME_INVITE_NOT_FOUND: 'Invite message not found',
  GAME_NOT_ACTIVE: 'No active game',
  GAME_NOT_PARTICIPANT: 'Not a player in this game',
  GAME_NOT_YOUR_TURN: 'Not your turn',
  GAME_PASS_NOT_ALLOWED: "Can't pass — valid moves available",
  GAME_MOVE_COORDS_REQUIRED: 'Move coordinates missing',
  GAME_INVALID_MOVE: 'Invalid move',
  GAME_RUN_ALREADY_SUBMITTED: 'Run already submitted',
  GAME_INVALID_MOVE_LOG: 'Invalid move log',
  GAME_UNKNOWN_ACTION: 'Unknown action',
  GAME_DOUBLE_BEFORE_ROLL: 'Doubling only before rolling',
  GAME_NO_CUBE_OWNERSHIP: "You don't own the cube",
  GAME_NO_DOUBLE_PENDING: 'No double pending',
  GAME_OWN_DOUBLE: 'Your own double',
  GAME_NOT_ROLL_PHASE: 'Not in the roll phase',
  GAME_NOT_MOVE_PHASE: 'Not in the move phase',
  GAME_MOVES_REMAINING: 'Valid moves still remaining',
  GAME_NOTHING_TO_RESET: 'Nothing to reset',
  GAME_NO_MOVE_TO_RESET: 'No move to undo',
} satisfies Record<GameErrorCode, string>;
