'use client';

// Benutzer-Tabelle der Admin-Konsole als Client-Komponente:
// abonniert GET /api/admin/users/stream (SSE) und aktualisiert Online-Status
// + „Zuletzt online" live — ohne Reload. Die Seite (page.tsx, Server
// Component) lädt die Startdaten via Prisma und reicht sie serialisiert rein.

import { useEffect, useState } from 'react';
import { useUiI18n } from '@/lib/i18n/ui/provider';
import { UserActions } from './actions';
import {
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

// Serialisierbare Zeile (Dates als ISO-Strings, s. page.tsx).
export interface AdminUserRow {
  id: string;
  email: string;
  name: string;
  role: string;
  isActive: boolean;
  isOnline: boolean;
  lastSeen: string | null;
  lastPlatform: string | null;
  lastAppVersion: string | null;
  lastAppBuild: string | null;
  lastApiVersion: string | null;
  lastUserAgent: string | null;
  createdAt: string;
}

interface PresenceEntry {
  isOnline: boolean;
  lastSeen: string | null;
}

// Payload des `presence`-SSE-Events (app/api/admin/users/stream).
interface PresencePayload {
  users?: { id: string; isOnline: boolean; lastSeen: string | null }[];
}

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

export function UsersTable({ users }: { users: AdminUserRow[] }) {
  const { t, locale } = useUiI18n();

  // Live-Presence aus dem SSE-Stream; überlagert die servergerenderten Werte.
  const [presence, setPresence] = useState<Record<string, PresenceEntry>>({});
  // `now` wird pro SSE-Event mitgezogen → relative Zeiten rechnen alle ~5 s neu.
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const es = new EventSource('/api/admin/users/stream');
    const onPresence = (e: MessageEvent) => {
      try {
        const payload = JSON.parse(e.data as string) as PresencePayload;
        if (!Array.isArray(payload.users)) return;
        setPresence(
          Object.fromEntries(
            payload.users.map((u) => [u.id, { isOnline: u.isOnline, lastSeen: u.lastSeen }]),
          ),
        );
        setNow(Date.now());
      } catch {
        // Defektes Event ignorieren — nächster Snapshot kommt in ~5 s.
      }
    };
    es.addEventListener('presence', onPresence);
    // EventSource reconnected bei Fehlern selbst; beim Unmount sauber schließen.
    return () => {
      es.close();
    };
  }, []);

  // „gerade eben" / „vor 3 Min" / „vor 2 Std" / Datum bei >24 h / „—" ohne Wert.
  function formatLastSeen(iso: string | null): string {
    if (!iso) return '—';
    const ts = new Date(iso).getTime();
    if (Number.isNaN(ts)) return '—';
    const diffMin = Math.floor((now - ts) / 60_000);
    if (diffMin < 1) return t('admin.users.last_seen_just_now');
    if (diffMin < 60) return t('admin.users.last_seen_minutes', { count: diffMin });
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return t('admin.users.last_seen_hours', { count: diffHours });
    return new Date(ts).toLocaleDateString(locale);
  }

  return (
    <>
      <div className={TABLE_WRAP}>
        <table className={TABLE}>
          <thead>
            <tr className={THEAD_ROW}>
              <th className={TH}>{t('admin.common.name')}</th>
              <th className={TH}>{t('admin.common.email')}</th>
              <th className={TH}>{t('admin.users.col_role')}</th>
              <th className={TH}>{t('admin.common.status')}</th>
              <th className={TH}>{t('admin.common.online')}</th>
              <th className={TH}>{t('admin.users.col_last_seen')}</th>
              <th className={TH}>{t('admin.users.col_client')}</th>
              <th className={TH}>{t('admin.common.registered')}</th>
              <th className={`${TH} text-right`}>{t('admin.common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => {
              const live = presence[user.id];
              const isOnline = live?.isOnline ?? user.isOnline;
              const lastSeen = live ? live.lastSeen : user.lastSeen;
              return (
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
                      {t(user.isActive ? 'admin.users.status_active' : 'admin.users.status_inactive')}
                    </Badge>
                  </td>
                  <td className={TD}>
                    <OnlineDot online={isOnline} locale={locale} />
                  </td>
                  <td className={TD}>
                    {isOnline ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-400 text-xs font-medium whitespace-nowrap">
                        <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400" />
                        {t('admin.common.online')}
                      </span>
                    ) : (
                      // suppressHydrationWarning: relative Zeit hängt an Date.now(),
                      // SSR- und Hydration-Zeitpunkt können eine Minutengrenze kreuzen.
                      <span
                        className="text-neutral-500 text-xs whitespace-nowrap"
                        title={lastSeen ? new Date(lastSeen).toLocaleString(locale) : undefined}
                        suppressHydrationWarning
                      >
                        {formatLastSeen(lastSeen)}
                      </span>
                    )}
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
                    {new Date(user.createdAt).toLocaleDateString(locale)}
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
              );
            })}
          </tbody>
        </table>
      </div>

      {users.length === 0 && (
        <EmptyState
          title={t('admin.users.empty_title')}
          hint={t('admin.users.empty_hint')}
        />
      )}
    </>
  );
}
