import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

const TEST_PASSWORD = 'Test1234';

const admin = {
  email: process.env.ADMIN_EMAIL || 'admin@example.com',
  name: 'Robin',
  statusText: 'Schnack Admin',
};

const testUsers = [
  { email: 'robin@test.de', name: 'Robin', statusText: 'Entwickler von Schnack' },
  { email: 'anna@test.de', name: 'Anna', statusText: 'Hey, ich benutze Schnack!' },
  { email: 'max@test.de', name: 'Max', statusText: 'Auf der Suche nach Abenteuer' },
  { email: 'ben@test.de', name: 'Ben', statusText: 'Bereit für Gruppenchats' },
];

async function main() {
  console.log('Seeding Schnack database...');

  // Admin-Passwort aus Env (nie committen). Fallback nur für lokale Entwicklung.
  if (!process.env.ADMIN_PASSWORD) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('ADMIN_PASSWORD muss in Produktion gesetzt sein');
    }
    console.warn('  ⚠ ADMIN_PASSWORD nicht gesetzt — nutze Test-Passwort. NICHT für Produktion!');
  }
  const adminHash = await bcrypt.hash(process.env.ADMIN_PASSWORD || TEST_PASSWORD, 12);

  // Master-Admin anlegen
  const adminUser = await prisma.user.upsert({
    where: { email: admin.email },
    update: { role: 'ADMIN' },
    create: {
      email: admin.email,
      password: adminHash,
      name: admin.name,
      statusText: admin.statusText,
      role: 'ADMIN',
      settings: { create: {} },
    },
  });
  console.log(`  Admin: ${adminUser.name} (${adminUser.email}) — ${adminUser.id}`);

  // Test-User anlegen
  const hashedPassword = await bcrypt.hash(TEST_PASSWORD, 12);

  for (const userData of testUsers) {
    const user = await prisma.user.upsert({
      where: { email: userData.email },
      update: {},
      create: {
        email: userData.email,
        password: hashedPassword,
        name: userData.name,
        statusText: userData.statusText,
        settings: { create: {} },
      },
    });
    console.log(`  User: ${user.name} (${user.email}) — ${user.id}`);
  }

  // Kontakte zwischen Admin und erstem Test-User
  const allUsers = await prisma.user.findMany();
  if (allUsers.length >= 2) {
    await prisma.contact.upsert({
      where: {
        userId_contactId: { userId: allUsers[0].id, contactId: allUsers[1].id },
      },
      update: {},
      create: { userId: allUsers[0].id, contactId: allUsers[1].id },
    });
    await prisma.contact.upsert({
      where: {
        userId_contactId: { userId: allUsers[1].id, contactId: allUsers[0].id },
      },
      update: {},
      create: { userId: allUsers[1].id, contactId: allUsers[0].id },
    });
    console.log(`  Kontakte: ${allUsers[0].name} <-> ${allUsers[1].name}`);
  }

  console.log('Seed complete.');
  console.log(`Admin-Login: ${admin.email}`);
  console.log(`Test-Login: beliebiger Test-User mit Passwort "${TEST_PASSWORD}"`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
