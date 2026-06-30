import { prisma } from '@/lib/prisma';

export default async function AdminDashboardPage() {
  const [totalUsers, activeUsers, onlineUsers, totalMessages, totalConversations] =
    await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { isActive: true } }),
      prisma.user.count({ where: { isOnline: true } }),
      prisma.message.count(),
      prisma.conversation.count(),
    ]);

  const stats = [
    { label: 'Benutzer gesamt', value: totalUsers },
    { label: 'Aktive Benutzer', value: activeUsers },
    { label: 'Online', value: onlineUsers },
    { label: 'Nachrichten', value: totalMessages },
    { label: 'Unterhaltungen', value: totalConversations },
  ];

  return (
    <div>
      <h2 className="text-xl font-bold mb-6">Dashboard</h2>

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="bg-neutral-900 border border-neutral-800 rounded-xl p-4"
          >
            <p className="text-sm text-neutral-400">{stat.label}</p>
            <p className="text-2xl font-bold mt-1">{stat.value}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
