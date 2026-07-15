// Öffentliches Barrel der Server-i18n-Runtime (specs/i18n.md §4).
//
// WICHTIG (Betriebs-Falle, specs/i18n.md §4.2): `server.js` läuft als ROHE
// Quelle und importiert lib/* zur Laufzeit. Das Dockerfile kopiert bereits den
// gesamten `lib/`-Baum (`COPY --from=builder /app/lib ./lib`), womit `lib/i18n`
// automatisch mit im Prod-Image liegt — solange dieser Ordner unter `lib/` bleibt.
// Neue Runtime-Importe von server.js NICHT außerhalb von `lib/` ablegen.

export {
  type Locale,
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
  FALLBACK_LOCALE,
  isSupportedLocale,
  parseAcceptLanguage,
  negotiateLocale,
} from './locale';

export { format, type FormatArgs } from './format';
export { t } from './t';
export { pushText, resolvePushLocale } from './push-text';
export { apiError, type ApiErrorBody } from './api-error';
export {
  type ErrorCode,
  type AuthErrorCode,
  type ConversationsErrorCode,
  type ConvErrorCode,
  type MsgErrorCode,
  type GroupErrorCode,
  type PushErrorCode,
  type GameErrorCode,
  type ContactErrorCode,
  type KeysErrorCode,
  type MediaErrorCode,
  type AdminErrorCode,
  type SystemErrorCode,
  type PushTemplateKey,
  ALL_CODES,
  AUTH_CODES,
  CONV_CODES,
  MSG_CODES,
  GROUP_CODES,
  PUSH_CODES,
  GAME_CODES,
  CONTACT_CODES,
  KEYS_CODES,
  MEDIA_CODES,
  ADMIN_CODES,
  SYSTEM_CODES,
  PUSH_TEMPLATE_KEYS,
} from './messages/codes';
export { messages } from './messages';
export { pushTemplates } from './messages/push-templates';
