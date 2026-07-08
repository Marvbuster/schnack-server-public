import { prisma } from '@/lib/prisma';
import { BroadcastForm } from './actions';
import { BroadcastHistory } from './history';
import { PageHeader, Card, StatTile, SectionHeader, EmptyState } from '../ui';

// Verlauf wird auf die 50 neuesten Broadcasts begrenzt (kein Full-Table-Read).
const HISTORY_LIMIT = 50;

export default async function AdminBroadcastsPage() {
  const broadcasts = await prisma.broadcast.findMany({
    orderBy: { createdAt: 'desc' },
    take: HISTORY_LIMIT,
    select: { id: true, title: true, createdAt: true, expiresAt: true },
  });

  const ids = broadcasts.map((b) => b.id);

  // Effiziente Aggregate: globale Counts + gruppierte Recipient-Zahlen.
  // Der groupBy ist über die geladenen IDs gebounded (Guard: ids.length > 0).
  const [
    totalBroadcasts,
    totalRecipients,
    readRecipients,
    recipientGroups,
    readGroups,
    dismissedGroups,
  ] = await Promise.all([
    prisma.broadcast.count(),
    prisma.broadcastRecipient.count(),
    prisma.broadcastRecipient.count({ where: { readAt: { not: null } } }),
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

  const readRate =
    totalRecipients > 0 ? Math.round((readRecipients / totalRecipients) * 100) : 0;
  const truncated = totalBroadcasts > history.length;

  return (
    <div>
      <PageHeader
        title="Broadcast"
        subtitle="Ankündigungen an alle oder ausgewählte Nutzer senden"
      />

      {/* Kennzahlen */}
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 mb-8">
        <StatTile label="Broadcasts gesamt" value={totalBroadcasts} />
        <StatTile
          label="Empfänger gesamt"
          value={totalRecipients}
          hint={`${readRecipients.toLocaleString('de-DE')} gelesen`}
        />
        <StatTile
          label="Ø Gelesen-Rate"
          value={`${readRate.toLocaleString('de-DE')} %`}
          tone="positive"
          hint="über alle Broadcasts"
        />
      </div>

      {/* Neue Ankündigung */}
      <div className="mb-8">
        <SectionHeader title="Neue Ankündigung senden" />
        <Card className="p-4">
          <BroadcastForm />
        </Card>
      </div>

      {/* Historie */}
      <SectionHeader title="Verlauf" count={totalBroadcasts} />
      {truncated && (
        <p className="text-xs text-neutral-500 -mt-1 mb-3">
          Zeige die {history.length.toLocaleString('de-DE')} neuesten von{' '}
          {totalBroadcasts.toLocaleString('de-DE')}.
        </p>
      )}
      {history.length === 0 ? (
        <Card className="p-0">
          <EmptyState
            title="Noch keine Ankündigungen."
            hint="Sende oben deine erste Ankündigung."
          />
        </Card>
      ) : (
        <Card className="overflow-hidden divide-y divide-neutral-800/50">
          <BroadcastHistory history={history} />
        </Card>
      )}
    </div>
  );
}
