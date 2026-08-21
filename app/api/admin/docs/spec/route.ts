import { NextRequest, NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { handleRouteError } from '@/lib/route-utils';

// OpenAPI-Spec für die Swagger-UI unter /admin/docs (nur Admin-Session).
// Liest docs/openapi.yaml zur LAUFZEIT vom Dateisystem — das Dockerfile muss
// docs/ in die Prod-Stage COPYen (gleiches Muster wie lib/ für server.js).
export async function GET(request: NextRequest) {
  try {
    requireAdminApi(request);

    const yaml = await readFile(
      path.join(process.cwd(), 'docs', 'openapi.yaml'),
      'utf8',
    );
    return new NextResponse(yaml, {
      headers: {
        'Content-Type': 'application/yaml; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse(request);
    }
    return handleRouteError(request, err, 'Fehler beim Laden der OpenAPI-Spec');
  }
}
