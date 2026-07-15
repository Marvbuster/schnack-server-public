import { prisma } from '@/lib/prisma';
import { getUiLocale } from '@/lib/i18n/ui/server';
import { tUi, type UiKey } from '@/lib/i18n/ui';
import { type Locale } from '@/lib/i18n/locale';
import { InviteForm, InviteActions } from './actions';
import {
  PageHeader,
  Card,
  StatTile,
  SectionHeader,
  Badge,
  EmptyState,
  TABLE_WRAP,
  TABLE,
  THEAD_ROW,
  TH,
  TR,
  TD,
} from '../ui';

const TAKE = 50;

type InviteStatus = 'pending' | 'used' | 'expired';

type InviteRow = {
  id: string;
  email: string;
  code: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
};

const SELECT = {
  id: true,
  email: true,
  code: true,
  createdAt: true,
  expiresAt: true,
  usedAt: true,
} as const;

export default async function AdminInvitesPage() {
  const locale = await getUiLocale();
  const t = (key: UiKey, args?: Record<string, string | number>) =>
    tUi(locale, key, args);
  const nf = (n: number) => n.toLocaleString(locale);
  const now = new Date();

  const [
    pendingCount,
    usedCount,
    expiredCount,
    totalCount,
    pending,
    used,
    expired,
  ] = await Promise.all([
    prisma.invite.count({ where: { usedAt: null, expiresAt: { gt: now } } }),
    prisma.invite.count({ where: { usedAt: { not: null } } }),
    prisma.invite.count({ where: { usedAt: null, expiresAt: { lte: now } } }),
    prisma.invite.count(),
    prisma.invite.findMany({
      where: { usedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
      take: TAKE,
      select: SELECT,
    }),
    prisma.invite.findMany({
      where: { usedAt: { not: null } },
      orderBy: { usedAt: 'desc' },
      take: TAKE,
      select: SELECT,
    }),
    prisma.invite.findMany({
      where: { usedAt: null, expiresAt: { lte: now } },
      orderBy: { expiresAt: 'desc' },
      take: TAKE,
      select: SELECT,
    }),
  ]);

  const conversion =
    totalCount > 0 ? Math.round((usedCount / totalCount) * 100) : 0;

  return (
    <div>
      <PageHeader
        title={t('admin.nav.invites')}
        subtitle={t('admin.invites.subtitle', { count: nf(totalCount) })}
      />

      {/* Funnel-Kacheln */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <StatTile
          label={t('admin.invites.stat_open')}
          value={pendingCount}
          tone="accent"
          hint={t('admin.invites.stat_open_hint')}
          locale={locale}
        />
        <StatTile
          label={t('admin.invites.stat_used')}
          value={usedCount}
          tone="positive"
          hint={t('admin.invites.stat_used_hint', { count: nf(conversion) })}
          locale={locale}
        />
        <StatTile
          label={t('admin.invites.stat_expired')}
          value={expiredCount}
          hint={t('admin.invites.stat_expired_hint')}
          locale={locale}
        />
        <StatTile
          label={t('admin.invites.stat_total')}
          value={totalCount}
          hint={t('admin.invites.stat_total_hint')}
          locale={locale}
        />
      </div>

      {/* Neue Einladung */}
      <Card className="p-4 mb-8">
        <SectionHeader title={t('admin.invites.section_new')} />
        <InviteForm />
      </Card>

      {/* Offene Einladungen */}
      <InviteSection
        locale={locale}
        title={t('admin.invites.stat_open')}
        status="pending"
        count={pendingCount}
        invites={pending}
        emptyTitle={t('admin.invites.empty_pending_title')}
        emptyHint={t('admin.invites.empty_pending_hint')}
      />

      {/* Eingelöste Einladungen */}
      <InviteSection
        locale={locale}
        title={t('admin.invites.stat_used')}
        status="used"
        count={usedCount}
        invites={used}
        emptyTitle={t('admin.invites.empty_used_title')}
      />

      {/* Abgelaufene Einladungen */}
      <InviteSection
        locale={locale}
        title={t('admin.invites.stat_expired')}
        status="expired"
        count={expiredCount}
        invites={expired}
        emptyTitle={t('admin.invites.empty_expired_title')}
      />
    </div>
  );
}

function InviteSection({
  locale,
  title,
  status,
  count,
  invites,
  emptyTitle,
  emptyHint,
}: {
  locale: Locale;
  title: string;
  status: InviteStatus;
  count: number;
  invites: InviteRow[];
  emptyTitle: string;
  emptyHint?: string;
}) {
  const dateColKey: UiKey =
    status === 'used'
      ? 'admin.invites.col_redeemed'
      : status === 'expired'
        ? 'admin.invites.col_expired'
        : 'admin.invites.col_expires';

  return (
    <div className="mb-8">
      <SectionHeader title={title} count={count} locale={locale} />
      {count > invites.length && (
        <p className="text-xs text-neutral-500 mb-2 -mt-1">
          {tUi(locale, 'admin.invites.shown_of', {
            shown: invites.length.toLocaleString(locale),
            count: count.toLocaleString(locale),
          })}
        </p>
      )}

      {invites.length === 0 ? (
        <Card className="p-0">
          <EmptyState title={emptyTitle} hint={emptyHint} />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead>
                <tr className={THEAD_ROW}>
                  <th className={TH}>{tUi(locale, 'admin.common.email')}</th>
                  <th className={TH}>{tUi(locale, 'admin.invites.col_code')}</th>
                  <th className={TH}>{tUi(locale, 'admin.common.created')}</th>
                  <th className={TH}>{tUi(locale, dateColKey)}</th>
                  <th className={TH}>{tUi(locale, 'admin.common.status')}</th>
                  <th className={`${TH} text-right`}>{tUi(locale, 'admin.common.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {invites.map((inv) => (
                  <InviteTableRow key={inv.id} invite={inv} status={status} locale={locale} />
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

const STATUS_BADGE: Record<
  InviteStatus,
  { variant: 'accent' | 'status-active' | 'neutral'; labelKey: UiKey }
> = {
  pending: { variant: 'accent', labelKey: 'admin.invites.badge_pending' },
  used: { variant: 'status-active', labelKey: 'admin.invites.badge_used' },
  expired: { variant: 'neutral', labelKey: 'admin.invites.badge_expired' },
};

function InviteTableRow({
  invite,
  status,
  locale,
}: {
  invite: InviteRow;
  status: InviteStatus;
  locale: Locale;
}) {
  const badge = STATUS_BADGE[status];
  const secondaryDate =
    status === 'used'
      ? invite.usedAt
      : status === 'expired'
        ? invite.expiresAt
        : invite.expiresAt;

  return (
    <tr className={TR}>
      <td className={TD}>
        <span
          className="block max-w-[220px] truncate text-white"
          title={invite.email}
        >
          {invite.email}
        </span>
      </td>
      <td className={TD}>
        <span
          className="block max-w-[140px] truncate font-mono text-xs text-neutral-400"
          title={invite.code}
        >
          {invite.code}
        </span>
      </td>
      <td className={`${TD} text-neutral-500 whitespace-nowrap`}>
        {new Date(invite.createdAt).toLocaleDateString(locale)}
      </td>
      <td className={`${TD} text-neutral-500 whitespace-nowrap`}>
        {secondaryDate
          ? new Date(secondaryDate).toLocaleDateString(locale)
          : '—'}
      </td>
      <td className={TD}>
        <Badge variant={badge.variant}>{tUi(locale, badge.labelKey)}</Badge>
      </td>
      <td className={`${TD} text-right`}>
        {status === 'pending' ? (
          <div className="flex justify-end">
            <InviteActions invite={invite} />
          </div>
        ) : (
          <span className="text-neutral-700">—</span>
        )}
      </td>
    </tr>
  );
}
