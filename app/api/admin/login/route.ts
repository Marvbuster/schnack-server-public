import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { comparePassword, normalizeEmail } from '@/lib/auth';
import { generateAdminToken, setAdminCookie } from '@/lib/admin-auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

export async function POST(request: NextRequest) {
  try {
    const { email: rawEmail, password } = await request.json();

    if (!rawEmail || !password) {
      return apiError(request, 'ADMIN_LOGIN_MISSING_FIELDS', 400);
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
      return apiError(request, 'ADMIN_INVALID_CREDENTIALS', 401);
    }

    const valid = await comparePassword(password, user.password);
    if (!valid) {
      return apiError(request, 'ADMIN_INVALID_CREDENTIALS', 401);
    }

    const token = generateAdminToken(user.id, user.email);
    const response = NextResponse.json({
      data: { user: { id: user.id, email: user.email, name: user.name } },
    });

    return setAdminCookie(response, token);
  } catch (err) {
    return handleRouteError(request, err, 'Anmeldung fehlgeschlagen');
  }
}
