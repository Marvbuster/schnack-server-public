import { prisma } from '@/lib/prisma';
import Link from 'next/link';
import { UserActions } from './actions';

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; search?: string }>;
}) {
  const { page: pageStr, search } = await searchParams;
  const page = Math.max(1, parseInt(pageStr || '1'));
  const pageSize = 20;

  const where = search
    ? {
        OR: [
          { name: { contains: search, mode: 'insensitive' as const } },
          { email: { contains: search, mode: 'insensitive' as const } },
        ],
      }
    : {};

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        isOnline: true,
        lastSeen: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.user.count({ where }),
  ]);

  const totalPages = Math.ceil(total / pageSize);

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-xl font-bold">Benutzer ({total})</h2>
        <Link
          href="/admin/invites"
          className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium rounded-lg transition-colors"
        >
          Einladen
        </Link>
      </div>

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
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-neutral-800 text-left text-neutral-400">
              <th className="px-4 py-3 font-medium">Name</th>
              <th className="px-4 py-3 font-medium">E-Mail</th>
              <th className="px-4 py-3 font-medium">Rolle</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Online</th>
              <th className="px-4 py-3 font-medium">Registriert</th>
              <th className="px-4 py-3 font-medium text-right">Aktionen</th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} className="border-b border-neutral-800/50 last:border-0">
                <td className="px-4 py-3 text-white">{user.name}</td>
                <td className="px-4 py-3 text-neutral-400">{user.email}</td>
                <td className="px-4 py-3">
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full ${
                      user.role === 'ADMIN'
                        ? 'bg-purple-500/20 text-purple-400'
                        : 'bg-neutral-800 text-neutral-400'
                    }`}
                  >
                    {user.role}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`text-xs ${user.isActive ? 'text-green-400' : 'text-red-400'}`}
                  >
                    {user.isActive ? 'Aktiv' : 'Inaktiv'}
                  </span>
                </td>
                <td className="px-4 py-3">
                  {user.isOnline && (
                    <span className="inline-block w-2 h-2 bg-green-400 rounded-full" />
                  )}
                </td>
                <td className="px-4 py-3 text-neutral-500">
                  {new Date(user.createdAt).toLocaleDateString('de-DE')}
                </td>
                <td className="px-4 py-3 text-right">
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

        {users.length === 0 && (
          <p className="text-neutral-500 text-center py-8">Keine Benutzer gefunden.</p>
        )}
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex gap-2 mt-4 justify-center">
          {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
            <Link
              key={p}
              href={`/admin/users?page=${p}${search ? `&search=${search}` : ''}`}
              className={`px-3 py-1 rounded text-sm ${
                p === page
                  ? 'bg-blue-600 text-white'
                  : 'bg-neutral-800 text-neutral-400 hover:text-white'
              }`}
            >
              {p}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
