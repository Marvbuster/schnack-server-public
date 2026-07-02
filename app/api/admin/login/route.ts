import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { comparePassword, normalizeEmail } from '@/lib/auth';
import { generateAdminToken, setAdminCookie } from '@/lib/admin-auth';
import { handleRouteError } from '@/lib/route-utils';

export async function POST(request: NextRequest) {
  try {
    const { email: rawEmail, password } = await request.json();

    if (!rawEmail || !password) {
      return NextResponse.json(
        { error: 'E-Mail und Passwort sind erforderlich' },
        { status: 400 },
      );
    }

    const email = normalizeEmail(rawEmail);

    const user = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        name: true,
        password: true,
        role: true,
        isActive: true,
      },
    });

    if (!user || !user.isActive || user.role !== 'ADMIN') {
      return NextResponse.json(
        { error: 'Ungültige Anmeldedaten' },
        { status: 401 },
      );
    }

    const valid = await comparePassword(password, user.password);
    if (!valid) {
      return NextResponse.json(
        { error: 'Ungültige Anmeldedaten' },
        { status: 401 },
      );
    }

    const token = generateAdminToken(user.id, user.email);
    const response = NextResponse.json({
      data: { user: { id: user.id, email: user.email, name: user.name } },
    });

    return setAdminCookie(response, token);
  } catch (err) {
    return handleRouteError(err, 'Anmeldung fehlgeschlagen');
  }
}
