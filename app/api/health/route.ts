import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { API_VERSION, MIN_CLIENT_VERSION } from '@/lib/version';

export async function GET() {
  let dbHealthy = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbHealthy = true;
  } catch {}

  const status = dbHealthy ? 'ok' : 'degraded';
  const statusCode = dbHealthy ? 200 : 503;

  return NextResponse.json({
    status,
    timestamp: new Date().toISOString(),
    version: API_VERSION,
    minClientVersion: MIN_CLIENT_VERSION,
    db: dbHealthy,
  }, { status: statusCode });
}
