import { prisma } from '@/lib/prisma';
import { getUiLocale } from '@/lib/i18n/ui/server';
import { tUi, type UiKey } from '@/lib/i18n/ui';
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

// Nachrichtentyp → i18n-Key (Auflösung mit aktiver Locale, s. unten).
const MESSAGE_TYPE_KEY: Record<string, UiKey> = {
  TEXT: 'admin.dashboard.msgtype_text',
  IMAGE: 'admin.dashboard.msgtype_image',
  VOICE: 'admin.dashboard.msgtype_voice',
  VIDEO: 'admin.dashboard.msgtype_video',
  DOCUMENT: 'admin.dashboard.msgtype_document',
  GAME: 'admin.dashboard.msgtype_game',
};

export default async function AdminDashboardPage() {
  const locale = await getUiLocale();
  const t = (key: UiKey, args?: Record<string, string | number>) =>
    tUi(locale, key, args);
  const nf = (n: number) => n.toLocaleString(locale);
  const df = (d: Date) => d.toLocaleDateString(locale);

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
    { label: t('admin.common.unknown'), value: unknownCount, color: CHART_COLORS[5] },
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
    if (rest > 0) top.push({ label: t('admin.common.other'), value: rest });
    return top;
  }

  const unknownLabel = t('admin.common.unknown');
  const appBuildData = topN(
    appBuildGroups.map((g) => ({ value: g.lastAppBuild, count: g._count._all })),
    6,
    unknownLabel,
  );
  const apiVersionData = topN(
    apiVersionGroups.map((g) => ({
      value: g.lastApiVersion,
      count: g._count._all,
    })),
    6,
    unknownLabel,
  );

  // --- Nachrichtentyp-Verteilung --------------------------------------------
  const messageTypeData = messageTypeGroups
    .map((g) => ({
      label: MESSAGE_TYPE_KEY[g.type] ? t(MESSAGE_TYPE_KEY[g.type]) : g.type,
      value: g._count._all,
    }))
    .sort((a, b) => b.value - a.value);

  // --- Signups (14 Tage) ----------------------------------------------------
  const signupData = signupDays.map((d, i) => ({
    label: d.label,
    value: signupCounts[i],
    title: t('admin.dashboard.signup_tooltip', {
      date: df(d.start),
      count: nf(signupCounts[i]),
    }),
  }));

  return (
    <div>
      <PageHeader
        title={t('admin.nav.dashboard')}
        subtitle={t('admin.dashboard.subtitle')}
      />

      {/* 2.1 Stat-Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        <StatTile
          label={t('admin.dashboard.stat_users_total')}
          value={totalUsers}
          hint={t('admin.dashboard.hint_plus_7d', { count: nf(newUsers7d) })}
          tone="positive"
          locale={locale}
        />
        <StatTile
          label={t('admin.dashboard.stat_online')}
          value={onlineUsers}
          hint={t('admin.dashboard.stat_online_hint', { count: nf(activeUsers) })}
          locale={locale}
        />
        <StatTile
          label={t('admin.dashboard.stat_new_users')}
          value={newUsers7d}
          hint={t('admin.dashboard.stat_new_users_hint', { count: nf(signups24h) })}
          tone="accent"
          locale={locale}
        />
        <StatTile
          label={t('admin.dashboard.stat_messages')}
          value={totalMessages}
          hint={t('admin.dashboard.hint_plus_7d', { count: nf(msgs7d) })}
          tone="positive"
          locale={locale}
        />
        <StatTile
          label={t('admin.dashboard.stat_open_invites')}
          value={openInvites}
          hint={t('admin.dashboard.stat_open_invites_hint', { count: nf(invitesUsed) })}
          locale={locale}
        />
        <StatTile
          label={t('admin.dashboard.stat_conversations')}
          value={totalConversations}
          hint={t('admin.dashboard.stat_conversations_hint', { count: nf(activeConvos) })}
          locale={locale}
        />
      </div>

      {/* 2.2 Plattform-Donut + 2.3 Versions-Bars */}
      <div className="grid lg:grid-cols-2 gap-4 mt-4">
        <Card className="p-4">
          <SectionHeader title={t('admin.dashboard.section_platforms')} />
          <Donut segments={platformSegments} locale={locale} />
        </Card>

        <Card className="p-4">
          <SectionHeader title={t('admin.dashboard.section_app_builds')} />
          <BarChart data={appBuildData} locale={locale} />
          <div className="mt-6">
            <SectionHeader title={t('admin.dashboard.section_api_versions')} />
            <BarChart data={apiVersionData} locale={locale} />
          </div>
        </Card>
      </div>

      {/* 2.4 Signups 14 Tage */}
      <Card className="p-4 mt-4">
        <SectionHeader title={t('admin.dashboard.section_signups')} />
        <VBarChart data={signupData} locale={locale} />
      </Card>

      {/* 2.5 Nachrichtentypen + 2.6 Letzte Registrierungen */}
      <div className="grid lg:grid-cols-2 gap-4 mt-4">
        <Card className="p-4">
          <SectionHeader title={t('admin.dashboard.section_message_types')} />
          <BarChart data={messageTypeData} locale={locale} />
        </Card>

        <Card className="overflow-hidden">
          <div className="p-4 pb-0">
            <SectionHeader title={t('admin.dashboard.section_recent_users')} />
          </div>
          {recentUsers.length === 0 ? (
            <EmptyState title={t('admin.dashboard.empty_users')} />
          ) : (
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead>
                  <tr className={THEAD_ROW}>
                    <th className={TH}>{t('admin.common.name')}</th>
                    <th className={TH}>{t('admin.common.email')}</th>
                    <th className={TH}>{t('admin.common.platform')}</th>
                    <th className={TH}>{t('admin.common.registered')}</th>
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
                        {df(u.createdAt)}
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
          <SectionHeader title={t('admin.dashboard.section_recent_broadcasts')} />
        </div>
        {recentBroadcasts.length === 0 ? (
          <EmptyState title={t('admin.dashboard.empty_broadcasts')} />
        ) : (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead>
                <tr className={THEAD_ROW}>
                  <th className={TH}>{t('admin.common.title')}</th>
                  <th className={TH}>{t('admin.common.created')}</th>
                  <th className={TH}>{t('admin.common.status')}</th>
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
                        {df(b.createdAt)}
                      </td>
                      <td className={TD}>
                        <Badge variant={active ? 'accent' : 'neutral'}>
                          {t(active ? 'admin.dashboard.status_active' : 'admin.dashboard.status_expired')}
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
