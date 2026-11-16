// Idempotenter Admin-Bootstrap — läuft beim Container-Start (nach migrate deploy).
// Legt den Admin aus ADMIN_EMAIL/ADMIN_PASSWORD an, falls er fehlt. Überschreibt
// NIE das Passwort eines bestehenden Admins (stellt nur die ADMIN-Rolle sicher),
// damit Re-Deploys ein per UI geändertes Passwort nicht zurücksetzen.
// Plain CommonJS + nur Prod-Dependencies (@prisma/client, bcryptjs) — kein tsx nötig.
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const bcrypt = require('bcryptjs');

async function main() {
  // Lowercase + trim: die Login-Routen normalisieren E-Mails inzwischen — würde der
  // Bootstrap eine groß geschriebene ADMIN_EMAIL unnormalisiert anlegen, fände der
  // Admin-Login (lowercased Input) den User NIE → Admin-Lockout.
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    console.log('[bootstrap-admin] ADMIN_EMAIL/ADMIN_PASSWORD nicht gesetzt — übersprungen.');
    return;
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      if (existing.role !== 'ADMIN') {
        await prisma.user.update({ where: { email }, data: { role: 'ADMIN' } });
        console.log(`[bootstrap-admin] Nutzer zu ADMIN befördert: ${email}`);
      } else {
        console.log(`[bootstrap-admin] Admin existiert bereits: ${email}`);
      }
    } else {
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(password, 12),
          name: 'Admin',
          role: 'ADMIN',
          settings: { create: {} },
        },
      });
      console.log(`[bootstrap-admin] Admin angelegt: ${email}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

// Bewusst immer exit 0: ein Bootstrap-Problem darf den Server-Start nicht blockieren.
main()
  .catch((e) => console.error('[bootstrap-admin] Fehler (Server startet trotzdem):', e.message))
  .finally(() => process.exit(0));
