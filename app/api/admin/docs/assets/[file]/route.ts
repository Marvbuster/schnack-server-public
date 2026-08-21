import { NextRequest, NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { handleRouteError } from '@/lib/route-utils';

// Self-hosted Swagger-UI-Assets für /admin/docs — bewusst KEIN CDN (Admin-IPs
// gehen nicht an Dritte, Self-Hosts funktionieren offline). Quelle ist das
// Prod-Dependency-Paket swagger-ui-dist in node_modules; process.cwd() ist im
// Container /app (npm ci --omit=dev installiert es dort).
//
// Whitelist statt Pfad-Durchreichung: kein Traversal, keine Überraschungen.
const ASSETS: Record<string, string> = {
  'swagger-ui.css': 'text/css; charset=utf-8',
  'swagger-ui-bundle.js': 'text/javascript; charset=utf-8',
};

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ file: string }> },
) {
  try {
    requireAdminApi(request);

    const { file } = await params;
    const contentType = ASSETS[file];
    if (!contentType) {
      // Leerer 404 (Asset-Pfad, kein API-Error-Contract nötig).
      return new NextResponse(null, { status: 404 });
    }

    const body = await readFile(
      path.join(process.cwd(), 'node_modules', 'swagger-ui-dist', file),
    );
    return new NextResponse(new Uint8Array(body), {
      headers: {
        'Content-Type': contentType,
        // Privat (Cookie-gegated) und kurz cachen — Versionswechsel des
        // Pakets soll nach spätestens einer Stunde greifen.
        'Cache-Control': 'private, max-age=3600',
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse(request);
    }
    return handleRouteError(request, err, 'Fehler beim Laden der Swagger-Assets');
  }
}
