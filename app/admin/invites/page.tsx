import { prisma } from '@/lib/prisma';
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
        title="Einladungen"
        subtitle={`${totalCount.toLocaleString('de-DE')} insgesamt erstellt`}
      />

      {/* Funnel-Kacheln */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <StatTile label="Offen" value={pendingCount} tone="accent" hint="noch gültig" />
        <StatTile
          label="Eingelöst"
          value={usedCount}
          tone="positive"
          hint={`${conversion} % Conversion`}
        />
        <StatTile label="Abgelaufen" value={expiredCount} hint="ungenutzt verfallen" />
        <StatTile label="Gesamt" value={totalCount} hint="alle Einladungen" />
      </div>

      {/* Neue Einladung */}
      <Card className="p-4 mb-8">
        <SectionHeader title="Neue Einladung erstellen" />
        <InviteForm />
      </Card>

      {/* Offene Einladungen */}
      <InviteSection
        title="Offen"
        status="pending"
        count={pendingCount}
        invites={pending}
        emptyTitle="Keine offenen Einladungen."
        emptyHint="Erstelle oben eine neue Einladung."
      />

      {/* Eingelöste Einladungen */}
      <InviteSection
        title="Eingelöst"
        status="used"
        count={usedCount}
        invites={used}
        emptyTitle="Noch keine Einladung eingelöst."
      />

      {/* Abgelaufene Einladungen */}
      <InviteSection
        title="Abgelaufen"
        status="expired"
        count={expiredCount}
        invites={expired}
        emptyTitle="Keine abgelaufenen Einladungen."
      />
    </div>
  );
}

function InviteSection({
  title,
  status,
  count,
  invites,
  emptyTitle,
  emptyHint,
}: {
  title: string;
  status: InviteStatus;
  count: number;
  invites: InviteRow[];
  emptyTitle: string;
  emptyHint?: string;
}) {
  const dateColLabel =
    status === 'used' ? 'Eingelöst' : status === 'expired' ? 'Abgelaufen' : 'Läuft ab';

  return (
    <div className="mb-8">
      <SectionHeader title={title} count={count} />
      {count > invites.length && (
        <p className="text-xs text-neutral-500 mb-2 -mt-1">
          {invites.length.toLocaleString('de-DE')} von{' '}
          {count.toLocaleString('de-DE')} angezeigt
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
                  <th className={TH}>E-Mail</th>
                  <th className={TH}>Code</th>
                  <th className={TH}>Erstellt</th>
                  <th className={TH}>{dateColLabel}</th>
                  <th className={TH}>Status</th>
                  <th className={`${TH} text-right`}>Aktionen</th>
                </tr>
              </thead>
              <tbody>
                {invites.map((inv) => (
                  <InviteTableRow key={inv.id} invite={inv} status={status} />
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
  { variant: 'accent' | 'status-active' | 'neutral'; label: string }
> = {
  pending: { variant: 'accent', label: 'Offen' },
  used: { variant: 'status-active', label: 'Eingelöst' },
  expired: { variant: 'neutral', label: 'Abgelaufen' },
};

function InviteTableRow({
  invite,
  status,
}: {
  invite: InviteRow;
  status: InviteStatus;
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
        {new Date(invite.createdAt).toLocaleDateString('de-DE')}
      </td>
      <td className={`${TD} text-neutral-500 whitespace-nowrap`}>
        {secondaryDate
          ? new Date(secondaryDate).toLocaleDateString('de-DE')
          : '—'}
      </td>
      <td className={TD}>
        <Badge variant={badge.variant}>{badge.label}</Badge>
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
