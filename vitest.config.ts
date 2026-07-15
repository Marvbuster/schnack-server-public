import { defineConfig, configDefaults } from 'vitest/config';
import { config as loadEnvFile } from 'dotenv';
import path from 'path';

// Die Live-Integration-Suites (api-auth / api-conversations / api-account / e2e) legen
// ihre Test-Accounts jetzt über den Invite-Flow an, da /api/auth/register invite-only
// (403) ist. Der geteilte Helper (__tests__/helpers/invite.ts) seedet dafür eine
// Invite-Zeile direkt via Prisma — der Test-Prozess braucht also DATABASE_URL.
// Aus .env.local laden, OHNE den gepinnten Test-JWT_SECRET zu überschreiben.
const fileEnv: Record<string, string> = {};
loadEnvFile({ path: path.resolve(__dirname, '.env.local'), processEnv: fileEnv });

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Globaler Stub des Token-Widerruf-Seams (assertSessionValid → "gültig"), damit der neue
    // Per-Request-DB-Check nicht in jeden lokalen prisma-Mock läuft. Reale Logik + Bump/Revoke:
    // __tests__/session-revocation.test.ts.
    setupFiles: ['./__tests__/setup.ts'],
    // web/ ist der eigenständige Vite/React-Web-Messenger mit eigener Vitest-Suite
    // (cd web && npm test). Nicht in die Server-Suite ziehen — sonst liefe seine
    // kat.test.ts mit falschem cwd (SSOT-Vektorpfad relativ zu web/, nicht Server-Root).
    exclude: [...configDefaults.exclude, 'web/**'],
    // Live-Integration-Setup läuft jetzt über den Invite-Flow (Prisma-Insert + redeem +
    // login pro User) statt eines einzelnen register-Calls. Unter voller Suite-Parallelität
    // braucht ein beforeAll dafür mehr als die 10s-Default-Toleranz.
    hookTimeout: 30000,
    env: {
      ...(fileEnv.DATABASE_URL ? { DATABASE_URL: fileEnv.DATABASE_URL } : {}),
      JWT_SECRET: 'test-secret-for-vitest-only',
      JWT_ACCESS_TTL: '3600',
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname),
    },
  },
});
