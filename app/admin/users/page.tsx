import { prisma } from '@/lib/prisma';
import Link from 'next/link';
import { getUiLocale } from '@/lib/i18n/ui/server';
import { tUi, type UiKey } from '@/lib/i18n/ui';
import { Pagination } from '../pagination';
import { PageHeader, Card } from '../ui';
import { UsersTable, type AdminUserRow } from './users-table';

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; search?: string }>;
}) {
  const { page: pageStr, search } = await searchParams;
  const locale = await getUiLocale();
  const t = (key: UiKey, args?: Record<string, string | number>) =>
    tUi(locale, key, args);
  const nf = (n: number) => n.toLocaleString(locale);
  const pageSize = 20;

  const where = search
    ? {
        OR: [
          { name: { contains: search, mode: 'insensitive' as const } },
          { email: { contains: search, mode: 'insensitive' as const } },
        ],
      }
    : {};

  // Zuerst zählen, damit die Seite robust auf [1, totalPages] geklemmt werden kann,
  // bevor skip/take berechnet werden (kein Out-of-Range-Fenster, kein Full-Scan).
  const total = await prisma.user.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const parsed = parseInt(pageStr || '1', 10);
  const page = Math.min(Math.max(1, Number.isNaN(parsed) ? 1 : parsed), totalPages);

  const users = await prisma.user.findMany({
    where,
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      isOnline: true,
      lastSeen: true,
      lastPlatform: true,
      lastAppVersion: true,
      lastAppBuild: true,
      lastApiVersion: true,
      lastUserAgent: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
    skip: (page - 1) * pageSize,
    take: pageSize,
  });

  // Serialisierbare Rows für die Client-Tabelle (Dates → ISO-Strings).
  // Die Tabelle selbst ist eine Client-Komponente (users-table.tsx), damit sie
  // Presence-Updates live per SSE (/api/admin/users/stream) einspielen kann.
  const rows: AdminUserRow[] = users.map((u) => ({
    ...u,
    lastSeen: u.lastSeen ? u.lastSeen.toISOString() : null,
    createdAt: u.createdAt.toISOString(),
  }));

  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  const makeHref = (p: number) =>
    `/admin/users?page=${p}${search ? `&search=${encodeURIComponent(search)}` : ''}`;

  return (
    <div>
      <PageHeader
        title={t('admin.nav.users')}
        subtitle={t('admin.users.subtitle', { count: nf(total) })}
        action={
          <Link
            href="/admin/invites"
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium rounded-lg transition-colors"
          >
            {t('admin.users.invite_button')}
          </Link>
        }
      />

      {/* Suche */}
      <form className="mb-4">
        <input
          name="search"
          type="text"
          defaultValue={search || ''}
          placeholder={t('admin.users.search_placeholder')}
          className="w-full max-w-sm px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500 text-sm"
        />
      </form>

      {/* Tabelle (Client-Komponente mit SSE-Live-Presence) */}
      <Card className="overflow-hidden">
        <UsersTable users={rows} />
      </Card>

      {/* Ergebnis-Zähler + Pagination */}
      <div className="mt-4 flex flex-col gap-2">
        <p className="text-xs text-neutral-500">
          {total === 0
            ? t('admin.users.no_results')
            : t('admin.users.showing_range', {
                from: nf(from),
                to: nf(to),
                total: nf(total),
              })}
        </p>
        <Pagination page={page} totalPages={totalPages} makeHref={makeHref} locale={locale} />
      </div>
    </div>
  );
}
