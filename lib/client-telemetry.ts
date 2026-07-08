import type { NextRequest } from 'next/server';
import { prisma } from './prisma';

/**
 * Client-Telemetrie aus REST-Requests — ergänzt die Socket-Erfassung in server.js.
 *
 * Warum zusätzlich REST: der iOS-Socket-Handshake (Starscream/forceWebsockets) sendet
 * KEINEN brauchbaren User-Agent, und der `X-API-Version`-Header liegt nur am REST-Weg.
 * Über REST greift die RÜCKWÄRTS-Sicht auf Alt-Clients:
 *   - iOS: URLSession-Default-UA trägt "Darwin" + "Schnack/<build>" → Plattform + Build.
 *   - Android (alt): OkHttp-UA gibt nur die Plattform, aber `X-API-Version` als groben
 *     Alters-Indikator (exakter versionCode ist bei Alt-Installs NICHT rekonstruierbar).
 *   - Neue Builds: `X-Client-*` (falls gesendet) exakt; sonst wie oben.
 *
 * In-Memory-Throttle: pro User nur schreiben, wenn sich die Signatur ändert oder die TTL
 * abgelaufen ist — sonst gäbe es einen DB-Write pro Request. Fire-and-forget.
 */

const throttle = new Map<string, { sig: string; at: number }>();
const TTL_MS = 60 * 60 * 1000; // 1h

function derive(request: NextRequest) {
  const ua = request.headers.get('user-agent');
  const apiVersion = request.headers.get('x-api-version');
  let platform = (request.headers.get('x-client-platform') || '').toLowerCase() || null;
  const appVersion = request.headers.get('x-client-version');
  let appBuild = request.headers.get('x-client-build');
  if (!platform && ua) {
    if (/darwin|cfnetwork/i.test(ua)) platform = 'ios';
    else if (/okhttp|android/i.test(ua)) platform = 'android';
  }
  if (!appBuild && ua) {
    const m = ua.match(/Schnack\/(\S+)/i);
    if (m) appBuild = m[1];
  }
  return { platform, apiVersion, appVersion, appBuild, userAgent: ua };
}

export function captureClientTelemetry(request: NextRequest, userId: string): void {
  // MUSS bombensicher sein: der Aufrufer (getAuthFromRequest) läuft in einem try/catch,
  // das sonst einen Fehler hier als "Token invalid" fehlinterpretieren würde. Niemals werfen.
  try {
    const ci = derive(request);
    if (!ci.platform && !ci.apiVersion && !ci.appBuild && !ci.userAgent) return;

    const sig = `${ci.platform}|${ci.apiVersion}|${ci.appVersion}|${ci.appBuild}`;
    const now = Date.now();
    const prev = throttle.get(userId);
    if (prev && prev.sig === sig && now - prev.at < TTL_MS) return;
    throttle.set(userId, { sig, at: now });

    // Conditional-Spread: fehlende Signale überschreiben KEINE bekannten Werte.
    prisma.user.update({
      where: { id: userId },
      data: {
        ...(ci.platform ? { lastPlatform: ci.platform } : {}),
        ...(ci.apiVersion ? { lastApiVersion: ci.apiVersion } : {}),
        ...(ci.appVersion ? { lastAppVersion: ci.appVersion } : {}),
        ...(ci.appBuild ? { lastAppBuild: ci.appBuild } : {}),
        ...(ci.userAgent ? { lastUserAgent: ci.userAgent } : {}),
      },
    }).catch(() => {});
  } catch {
    // fire-and-forget — Telemetrie darf den Auth-Pfad nie beeinflussen
  }
}
