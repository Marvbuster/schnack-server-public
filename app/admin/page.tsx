import { prisma } from '@/lib/prisma';
import {
  PageHeader,
  Card,
  StatTile,
  SectionHeader,
  PlatformBadge,
  EmptyState,
  Badge,
  BarChart,
  VBarChart,
  Donut,
  CHART_COLORS,
  TABLE_WRAP,
  TABLE,
  THEAD_ROW,
  TH,
  TR,
  TD,
} from './ui';

// ---------------------------------------------------------------------------
// Signup-Tagesfenster (letzte 14 Tage, lokale Tagesgrenzen).
// ---------------------------------------------------------------------------
function buildSignupDays() {
  const days: { start: Date; end: Date; label: string }[] = [];
  const base = new Date();
  base.setHours(0, 0, 0, 0);
  for (let i = 13; i >= 0; i--) {
    const start = new Date(base);
    start.setDate(base.getDate() - i);
    const end = new Date(start);
    end.setDate(start.getDate() + 1);
    days.push({ start, end, label: `${start.getDate()}.` });
  }
  return days;
}

// Deutsche Labels für Nachrichtentypen.
const MESSAGE_TYPE_LABEL: Record<string, string> = {
  TEXT: 'Text',
  IMAGE: 'Bild',
  VOICE: 'Sprache',
  VIDEO: 'Video',
  DOCUMENT: 'Dokument',
  GAME: 'Spiel',
};

export default async function AdminDashboardPage() {
  const now = new Date();
  const d1 = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const d7 = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const signupDays = buildSignupDays();

  const [
    totalUsers,
    onlineUsers,
    activeUsers,
    newUsers7d,
    signups24h,
    totalMessages,
    msgs7d,
    openInvites,
    invitesUsed,
    totalConversations,
    activeConvos,
    platformGroups,
    appBuildGroups,
    apiVersionGroups,
    messageTypeGroups,
    signupCounts,
    recentUsers,
    recentBroadcasts,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { isOnline: true } }),
    prisma.user.count({ where: { isActive: true } }),
    prisma.user.count({ where: { createdAt: { gte: d7 } } }),
    prisma.user.count({ where: { createdAt: { gte: d1 } } }),
    prisma.message.count(),
    prisma.message.count({ where: { createdAt: { gte: d7 } } }),
    prisma.invite.count({ where: { usedAt: null, expiresAt: { gt: now } } }),
    prisma.invite.count({ where: { usedAt: { not: null } } }),
    prisma.conversation.count(),
    prisma.conversation.count({ where: { lastMessageAt: { gte: d7 } } }),
    prisma.user.groupBy({ by: ['lastPlatform'], _count: { _all: true } }),
    prisma.user.groupBy({ by: ['lastAppBuild'], _count: { _all: true } }),
    prisma.user.groupBy({ by: ['lastApiVersion'], _count: { _all: true } }),
    prisma.message.groupBy({ by: ['type'], _count: { _all: true } }),
    Promise.all(
      signupDays.map((d) =>
        prisma.user.count({
          where: { createdAt: { gte: d.start, lt: d.end } },
        }),
      ),
    ),
    prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      take: 8,
      select: {
        id: true,
        name: true,
        email: true,
        lastPlatform: true,
        createdAt: true,
      },
    }),
    prisma.broadcast.findMany({
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { id: true, title: true, createdAt: true, expiresAt: true },
    }),
  ]);

  // --- Plattform-Breakdown (Donut) ------------------------------------------
  let iosCount = 0;
  let androidCount = 0;
  let unknownCount = 0;
  for (const g of platformGroups) {
    const c = g._count._all;
    if (g.lastPlatform === 'ios') iosCount += c;
    else if (g.lastPlatform === 'android') androidCount += c;
    else unknownCount += c;
  }
  const platformSegments = [
    { label: 'iOS', value: iosCount, color: CHART_COLORS[0] },
    { label: 'Android', value: androidCount, color: CHART_COLORS[1] },
    { label: 'Unbekannt', value: unknownCount, color: CHART_COLORS[5] },
  ].filter((s) => s.value > 0);

  // --- Top-N-Helfer für groupBy-Verteilungen --------------------------------
  function topN(
    rows: { value: string | null; count: number }[],
    n: number,
    fallbackLabel: string,
  ) {
    const sorted = [...rows].sort((a, b) => b.count - a.count);
    const top = sorted.slice(0, n).map((r) => ({
      label: r.value ?? fallbackLabel,
      value: r.count,
    }));
    const rest = sorted.slice(n).reduce((sum, r) => sum + r.count, 0);
    if (rest > 0) top.push({ label: 'Andere', value: rest });
    return top;
  }

  const appBuildData = topN(
    appBuildGroups.map((g) => ({ value: g.lastAppBuild, count: g._count._all })),
    6,
    'Unbekannt',
  );
  const apiVersionData = topN(
    apiVersionGroups.map((g) => ({
      value: g.lastApiVersion,
      count: g._count._all,
    })),
    6,
    'Unbekannt',
  );

  // --- Nachrichtentyp-Verteilung --------------------------------------------
  const messageTypeData = messageTypeGroups
    .map((g) => ({
      label: MESSAGE_TYPE_LABEL[g.type] ?? g.type,
      value: g._count._all,
    }))
    .sort((a, b) => b.value - a.value);

  // --- Signups (14 Tage) ----------------------------------------------------
  const signupData = signupDays.map((d, i) => ({
    label: d.label,
    value: signupCounts[i],
    title: `${d.start.toLocaleDateString('de-DE')}: ${signupCounts[i].toLocaleString('de-DE')} Registrierung(en)`,
  }));

  return (
    <div>
      <PageHeader
        title="Dashboard"
        subtitle="Überblick über Nutzung und Telemetrie"
      />

      {/* 2.1 Stat-Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        <StatTile
          label="Benutzer gesamt"
          value={totalUsers}
          hint={`+${newUsers7d.toLocaleString('de-DE')} in 7 Tagen`}
          tone="positive"
        />
        <StatTile
          label="Jetzt online"
          value={onlineUsers}
          hint={`von ${activeUsers.toLocaleString('de-DE')} aktiven`}
        />
        <StatTile
          label="Neue User (7 Tage)"
          value={newUsers7d}
          hint={`${signups24h.toLocaleString('de-DE')} in 24 h`}
          tone="accent"
        />
        <StatTile
          label="Nachrichten gesamt"
          value={totalMessages}
          hint={`+${msgs7d.toLocaleString('de-DE')} in 7 Tagen`}
          tone="positive"
        />
        <StatTile
          label="Offene Einladungen"
          value={openInvites}
          hint={`${invitesUsed.toLocaleString('de-DE')} eingelöst`}
        />
        <StatTile
          label="Konversationen"
          value={totalConversations}
          hint={`${activeConvos.toLocaleString('de-DE')} aktiv (7 T)`}
        />
      </div>

      {/* 2.2 Plattform-Donut + 2.3 Versions-Bars */}
      <div className="grid lg:grid-cols-2 gap-4 mt-4">
        <Card className="p-4">
          <SectionHeader title="Plattform-Verteilung" />
          <Donut segments={platformSegments} />
        </Card>

        <Card className="p-4">
          <SectionHeader title="App-Builds" />
          <BarChart data={appBuildData} />
          <div className="mt-6">
            <SectionHeader title="API-Versionen" />
            <BarChart data={apiVersionData} />
          </div>
        </Card>
      </div>

      {/* 2.4 Signups 14 Tage */}
      <Card className="p-4 mt-4">
        <SectionHeader title="Registrierungen (14 Tage)" />
        <VBarChart data={signupData} />
      </Card>

      {/* 2.5 Nachrichtentypen + 2.6 Letzte Registrierungen */}
      <div className="grid lg:grid-cols-2 gap-4 mt-4">
        <Card className="p-4">
          <SectionHeader title="Nachrichtentypen" />
          <BarChart data={messageTypeData} />
        </Card>

        <Card className="overflow-hidden">
          <div className="p-4 pb-0">
            <SectionHeader title="Letzte Registrierungen" />
          </div>
          {recentUsers.length === 0 ? (
            <EmptyState title="Noch keine Registrierungen." />
          ) : (
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead>
                  <tr className={THEAD_ROW}>
                    <th className={TH}>Name</th>
                    <th className={TH}>E-Mail</th>
                    <th className={TH}>Plattform</th>
                    <th className={TH}>Registriert</th>
                  </tr>
                </thead>
                <tbody>
                  {recentUsers.map((u) => (
                    <tr key={u.id} className={TR}>
                      <td className={TD}>
                        <span
                          className="block max-w-[160px] truncate"
                          title={u.name}
                        >
                          {u.name}
                        </span>
                      </td>
                      <td className={TD}>
                        <span
                          className="block max-w-[200px] truncate text-neutral-400"
                          title={u.email}
                        >
                          {u.email}
                        </span>
                      </td>
                      <td className={TD}>
                        <PlatformBadge platform={u.lastPlatform} />
                      </td>
                      <td className={`${TD} text-neutral-500 whitespace-nowrap`}>
                        {u.createdAt.toLocaleDateString('de-DE')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {/* 2.7 Letzte Broadcasts */}
      <Card className="overflow-hidden mt-4">
        <div className="p-4 pb-0">
          <SectionHeader title="Letzte Broadcasts" />
        </div>
        {recentBroadcasts.length === 0 ? (
          <EmptyState title="Noch keine Broadcasts." />
        ) : (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead>
                <tr className={THEAD_ROW}>
                  <th className={TH}>Titel</th>
                  <th className={TH}>Erstellt</th>
                  <th className={TH}>Status</th>
                </tr>
              </thead>
              <tbody>
                {recentBroadcasts.map((b) => {
                  const active = !b.expiresAt || b.expiresAt > now;
                  return (
                    <tr key={b.id} className={TR}>
                      <td className={TD}>
                        <span
                          className="block max-w-[360px] truncate"
                          title={b.title}
                        >
                          {b.title}
                        </span>
                      </td>
                      <td className={`${TD} text-neutral-500 whitespace-nowrap`}>
                        {b.createdAt.toLocaleDateString('de-DE')}
                      </td>
                      <td className={TD}>
                        <Badge variant={active ? 'accent' : 'neutral'}>
                          {active ? 'Aktiv' : 'Abgelaufen'}
                        </Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
