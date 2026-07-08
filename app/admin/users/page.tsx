import { prisma } from '@/lib/prisma';
import Link from 'next/link';
import { UserActions } from './actions';
import { Pagination } from '../pagination';
import {
  PageHeader,
  Card,
  Badge,
  PlatformBadge,
  OnlineDot,
  EmptyState,
  TABLE_WRAP,
  TABLE,
  THEAD_ROW,
  TH,
  TR,
  TD,
} from '../ui';

// Nur den Versions-String ohne Plattform (die Plattform kommt als Badge davor):
// „Build 26" / „v1.0 (22)" / „API 0.22.0" / „—"
function formatVersion(u: {
  lastAppVersion: string | null;
  lastAppBuild: string | null;
  lastApiVersion: string | null;
}): string {
  if (u.lastAppVersion && u.lastAppBuild) return `v${u.lastAppVersion} (${u.lastAppBuild})`;
  if (u.lastAppBuild) return `Build ${u.lastAppBuild}`;
  if (u.lastApiVersion) return `API ${u.lastApiVersion}`;
  return '—';
}

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; search?: string }>;
}) {
  const { page: pageStr, search } = await searchParams;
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

  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  const makeHref = (p: number) =>
    `/admin/users?page=${p}${search ? `&search=${encodeURIComponent(search)}` : ''}`;

  return (
    <div>
      <PageHeader
        title="Benutzer"
        subtitle={`${total.toLocaleString('de-DE')} registriert`}
        action={
          <Link
            href="/admin/invites"
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium rounded-lg transition-colors"
          >
            Einladen
          </Link>
        }
      />

      {/* Suche */}
      <form className="mb-4">
        <input
          name="search"
          type="text"
          defaultValue={search || ''}
          placeholder="Name oder E-Mail suchen..."
          className="w-full max-w-sm px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500 text-sm"
        />
      </form>

      {/* Tabelle */}
      <Card className="overflow-hidden">
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead>
              <tr className={THEAD_ROW}>
                <th className={TH}>Name</th>
                <th className={TH}>E-Mail</th>
                <th className={TH}>Rolle</th>
                <th className={TH}>Status</th>
                <th className={TH}>Online</th>
                <th className={TH}>Client</th>
                <th className={TH}>Registriert</th>
                <th className={`${TH} text-right`}>Aktionen</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id} className={TR}>
                  <td className={TD}>
                    <span
                      className="block max-w-[160px] truncate text-white"
                      title={user.name}
                    >
                      {user.name}
                    </span>
                  </td>
                  <td className={TD}>
                    <span
                      className="block max-w-[220px] truncate text-neutral-400"
                      title={user.email}
                    >
                      {user.email}
                    </span>
                  </td>
                  <td className={TD}>
                    <Badge variant={user.role === 'ADMIN' ? 'role-admin' : 'role-user'}>
                      {user.role}
                    </Badge>
                  </td>
                  <td className={TD}>
                    <Badge variant={user.isActive ? 'status-active' : 'status-inactive'}>
                      {user.isActive ? 'Aktiv' : 'Inaktiv'}
                    </Badge>
                  </td>
                  <td className={TD}>
                    <OnlineDot online={user.isOnline} />
                  </td>
                  <td className={TD}>
                    <span
                      className="inline-flex items-center gap-2 max-w-[240px]"
                      title={user.lastUserAgent ?? undefined}
                    >
                      <PlatformBadge platform={user.lastPlatform} />
                      <span className="truncate text-neutral-400 text-xs">
                        {formatVersion(user)}
                      </span>
                    </span>
                  </td>
                  <td className={`${TD} text-neutral-500`}>
                    {new Date(user.createdAt).toLocaleDateString('de-DE')}
                  </td>
                  <td className={`${TD} text-right`}>
                    <UserActions
                      user={{
                        id: user.id,
                        name: user.name,
                        email: user.email,
                        isActive: user.isActive,
                        role: user.role,
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {users.length === 0 && (
          <EmptyState
            title="Keine Benutzer gefunden."
            hint="Suchbegriff anpassen oder neuen Nutzer einladen."
          />
        )}
      </Card>

      {/* Ergebnis-Zähler + Pagination */}
      <div className="mt-4 flex flex-col gap-2">
        <p className="text-xs text-neutral-500">
          {total === 0
            ? 'Keine Ergebnisse'
            : `Zeige ${from.toLocaleString('de-DE')}–${to.toLocaleString('de-DE')} von ${total.toLocaleString('de-DE')}`}
        </p>
        <Pagination page={page} totalPages={totalPages} makeHref={makeHref} />
      </div>
    </div>
  );
}
