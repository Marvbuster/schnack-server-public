// Zentrale Registry der API-Error-Codes pro Domäne (specs/api-error-codes.md).
//
// Regeln (append-only, SCREAMING_SNAKE, Domain-Präfix, Duplikat-Verbot über
// Domänen): siehe specs/api-error-codes.md §2. Jeder hier gelistete Code MUSS in
// allen drei Message-Modulen (de/en/fr) einen Text haben — das wird über
// `satisfies Record<…ErrorCode, string>` compile-time erzwungen (§4).
//
// STAGE 2 (P2-Server-Domain-Tasks, je `specs/api-error-codes/<domain>.md`):
// Domänen werden nach und nach migriert. Bereits umgestellt: push, auth, account,
// conversations, games, contacts, reports, invites, web-login, keys, media, admin.

/**
 * Auth & Session (`AUTH_`) — specs/api-error-codes/auth.md.
 * Enthält zusätzlich den grandfathered, präfixlosen Bestandscode `INVITE_ONLY`
 * (specs/api-error-codes.md §2.4 — bereits Client-Contract, wird NICHT umbenannt).
 * Scope-Hinweis: die Web-Login-Channel-Routen (app/api/auth/web/**) gehören zur
 * Domäne Web-Login (`WEBLOGIN_`/Bestand `CHANNEL_*`, specs/api-error-codes.md §3 →
 * push.md) und werden NICHT hier migriert.
 */
export const AUTH_CODES = [
  'AUTH_UNAUTHORIZED',
  'AUTH_INVALID_CREDENTIALS',
  'AUTH_MISSING_CREDENTIALS',
  'AUTH_USER_NOT_FOUND',
  'AUTH_REFRESH_TOKEN_REQUIRED',
  'AUTH_REFRESH_TOKEN_INVALID',
  'AUTH_ACCOUNT_DISABLED',
  // Grandfathered (§2.4): kein Domain-Präfix, seit jeher Client-Contract.
  'INVITE_ONLY',
] as const;

/**
 * Conversations & Messages & Gruppen — specs/api-error-codes/conversations.md.
 * Drei Präfixe teilen sich ein Message-Modul (`conversations.ts`):
 *   CONV_  — 1:1-/Gruppen-Konversationen (Zugriff, Existenz, Mute)
 *   MSG_   — Nachrichten (Senden/Bearbeiten/Löschen/Reaktionen)
 *   GROUP_ — Gruppen-Verwaltung (Mitglieder, Rollen, Einladungen, Avatar, History)
 */
export const CONV_CODES = [
  'CONV_FORBIDDEN',
  'CONV_NOT_FOUND',
  'CONV_SELF_NOT_ALLOWED',
  'CONV_INVALID_REQUEST',
] as const;

export const MSG_CODES = [
  'MSG_NOT_FOUND',
  'MSG_EDIT_FORBIDDEN',
  'MSG_DELETE_FORBIDDEN',
  'MSG_EDIT_WINDOW_EXPIRED',
  'MSG_NOT_EDITABLE',
  'MSG_NOT_REACTABLE',
  'MSG_INVALID_EMOJI',
  'MSG_INVALID_IDENTITY_KEY',
  'MSG_INVALID_REQUEST',
] as const;

export const GROUP_CODES = [
  'GROUP_NOT_FOUND',
  'GROUP_NOT_MEMBER',
  'GROUP_FORBIDDEN',
  'GROUP_INSUFFICIENT_RANK',
  'GROUP_TARGET_NOT_MEMBER',
  'GROUP_INVALID_ROLE',
  'GROUP_FOUNDER_STAYS_ADMIN',
  'GROUP_LAST_ADMIN',
  'GROUP_ASSIGN_ADMIN_FIRST',
  'GROUP_USE_LEAVE',
  'GROUP_NAME_REQUIRED',
  'GROUP_TOO_MANY_PARTICIPANTS',
  'GROUP_INVALID_REQUEST',
  'GROUP_LEAVE_FIRST',
  'GROUP_AVATAR_NOT_FOUND',
  'GROUP_AVATAR_FILE_REQUIRED',
  'GROUP_AVATAR_INVALID_TYPE',
  'GROUP_AVATAR_TOO_LARGE',
  'GROUP_INVITE_NOT_FOUND',
  'GROUP_INVITE_INVALID_FOR_HISTORY',
] as const;

/** Push (`PUSH_`) — specs/api-error-codes/push.md (Stage 2). */
export const PUSH_CODES = ['PUSH_INVALID_REQUEST', 'PUSH_INVALID_PLATFORM'] as const;

/**
 * Games (`GAME_`) — specs/api-error-codes/games.md.
 * `GAME_ALREADY_ACTIVE` ist Bestand (grandfathered, bereits Client-Contract —
 * specs/api-error-codes.md §2.4) und bleibt exakt so.
 */
export const GAME_CODES = [
  'GAME_ALREADY_ACTIVE',
  'GAME_NO_ACCESS',
  'GAME_INVITE_MESSAGE_REQUIRED',
  'GAME_INVALID_TYPE',
  'GAME_INVITE_NOT_FOUND',
  'GAME_NOT_ACTIVE',
  'GAME_NOT_PARTICIPANT',
  'GAME_NOT_YOUR_TURN',
  'GAME_PASS_NOT_ALLOWED',
  'GAME_MOVE_COORDS_REQUIRED',
  'GAME_INVALID_MOVE',
  'GAME_RUN_ALREADY_SUBMITTED',
  'GAME_INVALID_MOVE_LOG',
  'GAME_UNKNOWN_ACTION',
  'GAME_DOUBLE_BEFORE_ROLL',
  'GAME_NO_CUBE_OWNERSHIP',
  'GAME_NO_DOUBLE_PENDING',
  'GAME_OWN_DOUBLE',
  'GAME_NOT_ROLL_PHASE',
  'GAME_NOT_MOVE_PHASE',
  'GAME_MOVES_REMAINING',
  'GAME_NOTHING_TO_RESET',
  'GAME_NO_MOVE_TO_RESET',
] as const;

/** Contacts & Social (`CONTACT_`) — specs/api-error-codes/social.md. */
export const CONTACT_CODES = [
  'CONTACT_IDENTIFIER_REQUIRED',
  'CONTACT_USER_NOT_FOUND',
  'CONTACT_SELF_ADD',
  'CONTACT_REQUEST_NOT_POSSIBLE',
  'CONTACT_ALREADY_EXISTS',
  'CONTACT_NOT_FOUND',
  'CONTACT_REQUEST_NOT_FOUND',
] as const;

/**
 * Report / UGC-Meldung (`REPORT_`) — specs/api-error-codes/social.md.
 * Scope: app/api/reports (Nutzer/Inhalt melden, specs/appstore-compliance.md §2).
 * 401 nutzt den domänenfremden Bestandscode AUTH_UNAUTHORIZED. Feldnamen
 * (reportedUserId) bleiben unübersetzt (specs/i18n-glossary.md §2).
 */
export const REPORT_CODES = [
  'REPORT_TARGET_REQUIRED',
  'REPORT_INVALID_REASON',
  'REPORT_SELF',
] as const;

/**
 * Invites (`INVITE_`) — specs/api-error-codes/social.md.
 * Scope: Registrierungs-Invites (app/api/invite/[code]) + Gruppen-Einladungen
 * (app/api/invites, app/api/invites/[id]/{accept,decline}). Der grandfathered
 * Bestandscode `INVITE_ONLY` (Selbst-Registrierung deaktiviert) gehört zur
 * Auth-Domäne (AUTH_CODES) und wird NICHT hier geführt.
 */
export const INVITE_CODES = [
  'INVITE_NOT_FOUND',
  'INVITE_ALREADY_USED',
  'INVITE_EXPIRED',
  'INVITE_REGISTRATION_FIELDS_REQUIRED',
  'INVITE_PASSWORD_MISMATCH',
  'INVITE_PASSWORD_INVALID',
  'INVITE_USER_EXISTS',
  'INVITE_NOT_OPEN',
] as const;

/**
 * Account (`ACCOUNT_`) — specs/api-error-codes/auth.md (Account-Abschnitt).
 * Scope: app/api/users/me/** (Profil, Einstellungen, Passwort-/E-Mail-Änderung,
 * Avatar, Konto-Löschung) + app/api/users/[id] (öffentliches Profil). 401 nutzt
 * den domänenfremden Bestandscode AUTH_UNAUTHORIZED.
 * ACCOUNT_PASSWORD_INVALID: generischer Fallback-Text — der konkrete
 * validatePassword-Wortlaut bleibt zur Laufzeit als deprecated `error`-Feld
 * (lib/auth gehört zur Auth-/Account-Domäne), analog ADMIN_PASSWORD_INVALID.
 */
export const ACCOUNT_CODES = [
  'ACCOUNT_NAME_REQUIRED',
  'ACCOUNT_USER_NOT_FOUND',
  'ACCOUNT_ALREADY_DELETED',
  'ACCOUNT_CURRENT_PASSWORD_WRONG',
  'ACCOUNT_PASSWORD_INVALID',
  'ACCOUNT_PASSWORD_UNCHANGED',
  'ACCOUNT_EMAIL_INVALID',
  'ACCOUNT_EMAIL_UNCHANGED',
  'ACCOUNT_EMAIL_TAKEN',
  'ACCOUNT_AVATAR_FILE_REQUIRED',
  'ACCOUNT_AVATAR_TOO_LARGE',
  'ACCOUNT_AVATAR_INVALID_TYPE',
  'ACCOUNT_AVATAR_ACCESS_DENIED',
  'ACCOUNT_AVATAR_NOT_FOUND',
  'ACCOUNT_AVATAR_INVALID_KEY',
] as const;

/**
 * Web-Login (`WEBLOGIN_` + grandfathered `CHANNEL_*`/`INVALID_KEY`) —
 * specs/api-error-codes/web-login.md. Scope: app/api/auth/web/** (QR-Browser-
 * Login, specs/web-messenger-qr-login.md), lib/web-login.ts.
 * `INVALID_KEY`, `CHANNEL_GONE`, `CHANNEL_EXPIRED`, `CHANNEL_ALREADY_USED` sind
 * Bestand (grandfathered, präfixlos, bereits Client-Contract — specs/
 * api-error-codes.md §2.4) und werden hier zentralisiert, damit die Routen über
 * apiError() laufen (Fallbacktext lokalisiert; Codes byte-genau unverändert).
 * `WEBLOGIN_NOT_FOUND` ist neu (append-only). Das „Konto ist deaktiviert"-401
 * teilt sich den Auth-Code AUTH_ACCOUNT_DISABLED.
 */
export const WEBLOGIN_CODES = [
  'INVALID_KEY',
  'CHANNEL_EXPIRED',
  'CHANNEL_GONE',
  'CHANNEL_ALREADY_USED',
  'WEBLOGIN_NOT_FOUND',
] as const;

/** Keys & Crypto (`KEYS_`) — specs/api-error-codes/keys.md. */
export const KEYS_CODES = [
  'KEYS_BUNDLE_INCOMPLETE',
  'KEYS_BUNDLE_NOT_FOUND',
  'KEYS_PREKEYS_REQUIRED',
  'KEYS_TOO_MANY_PREKEYS',
  'KEYS_BACKUP_INCOMPLETE',
  'KEYS_BACKUP_NOT_FOUND',
] as const;

/**
 * Media & Upload (`MEDIA_`) — specs/api-error-codes/media.md.
 * Scope: app/api/upload/{image,video,file}, app/api/media/[id].
 * Reine Feld-Validierungs-Codes (…_REQUIRED / …_INVALID_REQUEST) sind für
 * reguläre Clients unerreichbar → Client-String optional (specs/api-error-codes.md §5).
 */
export const MEDIA_CODES = [
  'MEDIA_ACCESS_DENIED',
  'MEDIA_NOT_FOUND',
  'MEDIA_CONVERSATION_ID_REQUIRED',
  'MEDIA_NO_FILES',
  'MEDIA_TOO_MANY_FILES',
  'MEDIA_FILE_TOO_LARGE',
  'MEDIA_VIDEO_INVALID_REQUEST',
  'MEDIA_FILE_INVALID_REQUEST',
  'MEDIA_VIDEO_TOO_LARGE',
  'MEDIA_INVALID_VIDEO_TYPE',
  'MEDIA_VIDEO_TOO_LONG',
] as const;

/**
 * Admin & Broadcast (`ADMIN_`) — specs/api-error-codes/admin.md.
 * Scope: app/api/admin/**, Ankündigungen (app/api/broadcasts/**),
 * lib/admin-auth.ts. Admin-Konsole ist v1-Scope (Entscheidung E5).
 */
export const ADMIN_CODES = [
  'ADMIN_UNAUTHORIZED',
  'ADMIN_FORBIDDEN',
  'ADMIN_LOGIN_MISSING_FIELDS',
  'ADMIN_INVALID_CREDENTIALS',
  'ADMIN_USER_MISSING_FIELDS',
  'ADMIN_USER_INVALID_EMAIL',
  'ADMIN_USER_EMAIL_TAKEN',
  'ADMIN_USER_EMAIL_REGISTERED',
  'ADMIN_PASSWORD_INVALID',
  'ADMIN_CANNOT_MODIFY_SELF',
  'ADMIN_CANNOT_DELETE_SELF',
  'ADMIN_NO_CHANGES',
  'ADMIN_USER_NOT_FOUND',
  'ADMIN_INVITE_EMAIL_REQUIRED',
  'ADMIN_INVITE_USER_EXISTS',
  'ADMIN_INVITE_ALREADY_OPEN',
  'ADMIN_INVITE_NOT_FOUND',
  'ADMIN_BROADCAST_MISSING_FIELDS',
  'ADMIN_BROADCAST_TITLE_TOO_LONG',
  'ADMIN_BROADCAST_CONTENT_TOO_LONG',
  'ADMIN_BROADCAST_INVALID_LINK',
  'ADMIN_BROADCAST_INVALID_TTL',
  'ADMIN_BROADCAST_INVALID_USERIDS',
  'ADMIN_BROADCAST_NOT_FOUND',
] as const;

/**
 * Rate/Infra (`RATE_`, `SRV_`) + grandfathered System-Codes —
 * specs/api-error-codes/system.md, §2.4.
 *
 * `UNREAD` wird aktiv per apiError() gesendet (Broadcast-Zwangslese,
 * app/api/broadcasts/[id]/dismiss). `SRV_INTERNAL` ist der generische 500er-Code
 * (jede unerwartete Route-Exception via handleRouteError, lib/route-utils.ts) —
 * stabiler Contract + lokalisierte generische Meldung, der deutsche Kontext-Text
 * wird zum reinen Server-LOG. `RATE_LIMITED`, `PAYLOAD_TOO_LARGE`,
 * `CLIENT_OUTDATED` sind Bestandsschutz (§2.4) und leben als rohe Literale im
 * Edge-Layer (server.js / proxy.ts, die lib/i18n NICHT importieren) — hier
 * registriert fürs Server-Key-Manifest (i18n.md §3.4) + Message-Parität; die
 * Edge-Texte bleiben deprecated-DE.
 */
export const SYSTEM_CODES = [
  'SRV_INTERNAL',
  'UNREAD',
  'RATE_LIMITED',
  'PAYLOAD_TOO_LARGE',
  'CLIENT_OUTDATED',
] as const;

export type AuthErrorCode = (typeof AUTH_CODES)[number];
export type ConvErrorCode = (typeof CONV_CODES)[number];
export type MsgErrorCode = (typeof MSG_CODES)[number];
export type GroupErrorCode = (typeof GROUP_CODES)[number];
export type PushErrorCode = (typeof PUSH_CODES)[number];
export type GameErrorCode = (typeof GAME_CODES)[number];
export type ContactErrorCode = (typeof CONTACT_CODES)[number];
export type ReportErrorCode = (typeof REPORT_CODES)[number];
export type InviteErrorCode = (typeof INVITE_CODES)[number];
export type AccountErrorCode = (typeof ACCOUNT_CODES)[number];
export type WebloginErrorCode = (typeof WEBLOGIN_CODES)[number];
export type KeysErrorCode = (typeof KEYS_CODES)[number];
export type MediaErrorCode = (typeof MEDIA_CODES)[number];
export type AdminErrorCode = (typeof ADMIN_CODES)[number];
export type SystemErrorCode = (typeof SYSTEM_CODES)[number];

/** Alle Codes des `conversations.ts`-Message-Moduls (CONV_ | MSG_ | GROUP_). */
export type ConversationsErrorCode = ConvErrorCode | MsgErrorCode | GroupErrorCode;

/** Union aller bekannten Error-Codes. */
export type ErrorCode =
  | AuthErrorCode
  | ConversationsErrorCode
  | PushErrorCode
  | GameErrorCode
  | ContactErrorCode
  | ReportErrorCode
  | InviteErrorCode
  | AccountErrorCode
  | WebloginErrorCode
  | KeysErrorCode
  | MediaErrorCode
  | AdminErrorCode
  | SystemErrorCode;

/** Flache Liste aller Codes (Runtime-Check auf Duplikate im Paritäts-Test). */
export const ALL_CODES: readonly ErrorCode[] = [
  ...AUTH_CODES,
  ...CONV_CODES,
  ...MSG_CODES,
  ...GROUP_CODES,
  ...PUSH_CODES,
  ...GAME_CODES,
  ...CONTACT_CODES,
  ...REPORT_CODES,
  ...INVITE_CODES,
  ...ACCOUNT_CODES,
  ...WEBLOGIN_CODES,
  ...KEYS_CODES,
  ...MEDIA_CODES,
  ...ADMIN_CODES,
  ...SYSTEM_CODES,
];

/**
 * Push-Notification-Templates (specs/i18n.md G8/§4.1, Entscheidung E9).
 *
 * KEINE Error-Codes — die 4 vom Server gerenderten Push-Texte. Bewusst getrennt
 * von `ErrorCode`/`apiError`, weil sie server-seitig in der gespeicherten
 * Geräte-Locale gerendert werden (nicht in der Request-Locale) und andere
 * Interpolations-Args tragen ({inviterName}, {groupName}). Semantische Keys
 * (kein Deutsch-als-Key), Parität über de/en/fr wird compile-time erzwungen.
 */
export const PUSH_TEMPLATE_KEYS = [
  'new_message', // Body des Message-Pushs (Titel = Absendername, dynamisch)
  'announcement', // Titel des Admin-Broadcast-Pushs (Body = Broadcast-Titel)
  'group_invite_title', // Titel des Gruppen-Einladungs-Pushs
  'group_invite_body', // Body: „{inviterName} … {groupName} …"
] as const;

export type PushTemplateKey = (typeof PUSH_TEMPLATE_KEYS)[number];
