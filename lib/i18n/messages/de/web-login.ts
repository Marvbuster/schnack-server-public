import type { WebloginErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Glossar-konform
// (specs/i18n-glossary.md §3 Schlüssel/Verknüpftes Gerät, §6 Server-Fehlerton).
// „Channel" bleibt als Fachbegriff des QR-Web-Login-Protokolls stehen (verbatim
// aus dem Bestandscode). INVALID_KEY/CHANNEL_* sind grandfathered (Client-Contract).
export const webLogin = {
  INVALID_KEY: 'Ungültiger Schlüssel',
  CHANNEL_EXPIRED: 'Channel abgelaufen',
  CHANNEL_GONE: 'Channel bereits verwendet',
  CHANNEL_ALREADY_USED: 'Channel bereits verwendet',
  WEBLOGIN_NOT_FOUND: 'Nicht gefunden',
} satisfies Record<WebloginErrorCode, string>;
