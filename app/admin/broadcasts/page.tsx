import { prisma } from '@/lib/prisma';
import { BroadcastForm } from './actions';
import { BroadcastHistory } from './history';

export default async function AdminBroadcastsPage() {
  const broadcasts = await prisma.broadcast.findMany({
    orderBy: { createdAt: 'desc' },
    select: { id: true, title: true, createdAt: true, expiresAt: true },
  });

  const ids = broadcasts.map((b) => b.id);

  const [recipientGroups, readGroups, dismissedGroups] = await Promise.all([
    ids.length > 0
      ? prisma.broadcastRecipient.groupBy({
          by: ['broadcastId'],
          where: { broadcastId: { in: ids } },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    ids.length > 0
      ? prisma.broadcastRecipient.groupBy({
          by: ['broadcastId'],
          where: { broadcastId: { in: ids }, readAt: { not: null } },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    ids.length > 0
      ? prisma.broadcastRecipient.groupBy({
          by: ['broadcastId'],
          where: { broadcastId: { in: ids }, dismissedAt: { not: null } },
          _count: { _all: true },
        })
      : Promise.resolve([]),
  ]);

  const recipientMap = new Map(recipientGroups.map((g) => [g.broadcastId, g._count._all]));
  const readMap = new Map(readGroups.map((g) => [g.broadcastId, g._count._all]));
  const dismissedMap = new Map(dismissedGroups.map((g) => [g.broadcastId, g._count._all]));

  const now = new Date();
  // Datumsfelder als ISO-Strings — die Historie ist eine Client-Komponente
  // (aufklappbar), Props müssen serialisierbar sein.
  const history = broadcasts.map((b) => ({
    id: b.id,
    title: b.title,
    createdAt: b.createdAt.toISOString(),
    expiresAt: b.expiresAt?.toISOString() ?? null,
    recipientCount: recipientMap.get(b.id) ?? 0,
    readCount: readMap.get(b.id) ?? 0,
    dismissedCount: dismissedMap.get(b.id) ?? 0,
    expired: b.expiresAt != null && b.expiresAt < now,
  }));

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-xl font-bold">Broadcast</h2>
      </div>

      {/* Neue Ankündigung */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 mb-8">
        <h3 className="text-sm font-medium text-neutral-400 mb-3">Neue Ankündigung senden</h3>
        <BroadcastForm />
      </div>

      {/* Historie */}
      <h3 className="text-sm font-medium mb-2">
        <span className="text-neutral-300">Verlauf</span>
        <span className="text-neutral-600 ml-2">({history.length})</span>
      </h3>
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl overflow-hidden divide-y divide-neutral-800/50">
        <BroadcastHistory history={history} />
      </div>
    </div>
  );
}
