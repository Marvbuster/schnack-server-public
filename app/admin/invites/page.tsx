import { prisma } from '@/lib/prisma';
import { InviteForm, InviteActions } from './actions';

export default async function AdminInvitesPage() {
  const invites = await prisma.invite.findMany({
    orderBy: { createdAt: 'desc' },
  });

  const now = new Date();
  const enriched = invites.map((inv) => ({
    ...inv,
    status: inv.usedAt
      ? ('used' as const)
      : inv.expiresAt < now
        ? ('expired' as const)
        : ('pending' as const),
  }));

  const pending = enriched.filter((i) => i.status === 'pending');
  const used = enriched.filter((i) => i.status === 'used');
  const expired = enriched.filter((i) => i.status === 'expired');

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-xl font-bold">Einladungen</h2>
      </div>

      {/* Neue Einladung */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 mb-8">
        <h3 className="text-sm font-medium text-neutral-400 mb-3">Neue Einladung erstellen</h3>
        <InviteForm />
      </div>

      {/* Offene Einladungen */}
      <Section title="Offen" count={pending.length} color="text-blue-400">
        {pending.map((inv) => (
          <InviteRow key={inv.id} invite={inv} />
        ))}
      </Section>

      {/* Eingelöste Einladungen */}
      <Section title="Eingelöst" count={used.length} color="text-green-400">
        {used.map((inv) => (
          <InviteRow key={inv.id} invite={inv} />
        ))}
      </Section>

      {/* Abgelaufene Einladungen */}
      <Section title="Abgelaufen" count={expired.length} color="text-neutral-500">
        {expired.map((inv) => (
          <InviteRow key={inv.id} invite={inv} />
        ))}
      </Section>
    </div>
  );
}

function Section({
  title,
  count,
  color,
  children,
}: {
  title: string;
  count: number;
  color: string;
  children: React.ReactNode;
}) {
  if (count === 0) return null;

  return (
    <div className="mb-6">
      <h3 className="text-sm font-medium mb-2">
        <span className={color}>{title}</span>
        <span className="text-neutral-600 ml-2">({count})</span>
      </h3>
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl overflow-hidden divide-y divide-neutral-800/50">
        {children}
      </div>
    </div>
  );
}

function InviteRow({
  invite,
}: {
  invite: {
    id: string;
    email: string;
    code: string;
    status: 'pending' | 'used' | 'expired';
    createdAt: Date;
    expiresAt: Date;
    usedAt: Date | null;
  };
}) {
  const statusLabel = {
    pending: 'Offen',
    used: 'Eingelöst',
    expired: 'Abgelaufen',
  };

  const statusColor = {
    pending: 'bg-blue-500/20 text-blue-400',
    used: 'bg-green-500/20 text-green-400',
    expired: 'bg-neutral-800 text-neutral-500',
  };

  return (
    <div className="flex items-center justify-between px-4 py-3">
      <div>
        <p className="text-white text-sm">{invite.email}</p>
        <p className="text-neutral-500 text-xs mt-0.5">
          Erstellt: {new Date(invite.createdAt).toLocaleDateString('de-DE')}
          {invite.usedAt && (
            <> &middot; Eingelöst: {new Date(invite.usedAt).toLocaleDateString('de-DE')}</>
          )}
          {invite.status === 'pending' && (
            <> &middot; Läuft ab: {new Date(invite.expiresAt).toLocaleDateString('de-DE')}</>
          )}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <span className={`text-xs px-2 py-0.5 rounded-full ${statusColor[invite.status]}`}>
          {statusLabel[invite.status]}
        </span>
        {invite.status === 'pending' && <InviteActions invite={invite} />}
      </div>
    </div>
  );
}
