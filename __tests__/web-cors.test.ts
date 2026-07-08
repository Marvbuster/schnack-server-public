import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';

/**
 * CORS + Rate-Limit-Verdrahtung für den QR-Web-Login (specs/web-messenger-qr-login.md §4.4/§4.3).
 *
 * `proxy.ts` liest `WEB_APP_ORIGINS` beim Modul-Load → jeder Fall importiert das Modul
 * mit `vi.resetModules()` + gestubbter Env frisch. Zusätzlich wird per Quelltext-Check
 * verifiziert, dass die beiden neuen Auth-Pfade EXAKT im `AUTH_PATHS`-Set stehen
 * (der Poll-Pfad NICHT) und die Socket-CORS die Web-Origins mergt.
 */

const ALLOWED = 'https://web.schnack.example';
const FOREIGN = 'https://evil.example';

async function loadProxy(origins: string | undefined) {
  vi.resetModules();
  if (origins === undefined) vi.stubEnv('WEB_APP_ORIGINS', '');
  else vi.stubEnv('WEB_APP_ORIGINS', origins);
  const mod = await import('@/proxy');
  return mod.proxy as (req: NextRequest) => Response;
}

function req(method: string, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost:3000/api/auth/web/channel', { method, headers });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('proxy CORS — env-getrieben', () => {
  it('erlaubter Origin: OPTIONS-Preflight → 204 + exakte Header (inkl. X-Channel-Secret)', async () => {
    const proxy = await loadProxy(ALLOWED);
    const res = proxy(req('OPTIONS', { Origin: ALLOWED }));
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED);
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, POST, PUT, PATCH, DELETE, OPTIONS');
    const allowHeaders = res.headers.get('Access-Control-Allow-Headers') ?? '';
    expect(allowHeaders).toContain('X-Channel-Secret');
    expect(allowHeaders).toContain('X-API-Version');
    expect(allowHeaders).toContain('Authorization');
    expect(res.headers.get('Access-Control-Max-Age')).toBe('86400');
    expect(res.headers.get('Vary')).toBe('Origin');
    // KEINE Credentials (Bearer-Token, keine Cookies).
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });

  it('erlaubter Origin: normale Anfrage bekommt ACAO auf der Antwort', async () => {
    const proxy = await loadProxy(ALLOWED);
    const res = proxy(req('POST', { Origin: ALLOWED }));
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED);
    expect(res.headers.get('Vary')).toBe('Origin');
  });

  it('fremder Origin → keine ACAO-Header', async () => {
    const proxy = await loadProxy(ALLOWED);
    const res = proxy(req('OPTIONS', { Origin: FOREIGN }));
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('ohne WEB_APP_ORIGINS → keine ACAO-Header (heutiges Verhalten)', async () => {
    const proxy = await loadProxy(undefined);
    const res = proxy(req('OPTIONS', { Origin: ALLOWED }));
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('mehrere Origins kommaSepariert: nur exakte Treffer', async () => {
    const proxy = await loadProxy(`${ALLOWED}, https://other.example`);
    expect(proxy(req('OPTIONS', { Origin: 'https://other.example' })).status).toBe(204);
    expect(proxy(req('OPTIONS', { Origin: FOREIGN })).headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('server.js — AUTH_PATHS (Rate-Limit) + Socket-CORS-Verdrahtung', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../server.js'), 'utf8');
  const authPathsBlock = source.slice(
    source.indexOf('const AUTH_PATHS'),
    source.indexOf(']', source.indexOf('const AUTH_PATHS')),
  );

  it('Channel-Create + Authorize sind EXAKT im AUTH_PATHS-Set', () => {
    expect(authPathsBlock).toContain('"/api/auth/web/channel"');
    expect(authPathsBlock).toContain('"/api/auth/web/authorize"');
  });

  it('Poll-Pfad (mit UUID-Segment) ist NICHT im AUTH_PATHS-Set (bleibt generalLimiter)', () => {
    expect(authPathsBlock).not.toContain('"/api/auth/web/channel/"');
    // exact-match Set.has → das dynamische Segment fällt automatisch heraus.
  });

  it('Socket.io-CORS mergt die Web-Origins', () => {
    expect(source).toContain('...webAppOrigins');
  });

  it('WEB_APP_ORIGINS wird inline geparst (kein neuer lokaler Import in server.js)', () => {
    expect(source).toContain('process.env.WEB_APP_ORIGINS');
  });
});
