'use client';

import { useState } from 'react';
import { useUiI18n } from '@/lib/i18n/ui/provider';
import { Badge, EmptyState } from '../ui';

/** Zeile der Server-gerenderten Historie (Datumsfelder als ISO-Strings serialisiert). */
export interface HistoryEntry {
  id: string;
  title: string;
  createdAt: string;
  expiresAt: string | null;
  recipientCount: number;
  readCount: number;
  dismissedCount: number;
  expired: boolean;
}

interface BroadcastDetail {
  content: string;
  linkUrl: string | null;
  linkLabel: string | null;
  recipients: {
    userId: string;
    name: string;
    email: string;
    readAt: string | null;
    dismissedAt: string | null;
  }[];
}

/** Kleine Kennzahl-Pille rechts in der Zeile (z. B. „Gelesen 3/8"). */
function Pill({ label, value }: { label: string; value: string }) {
  return (
    <span className="hidden sm:inline-flex items-center gap-1 text-xs text-neutral-400 tabular-nums">
      <span className="text-neutral-500">{label}</span>
      <span className="text-neutral-300">{value}</span>
    </span>
  );
}

/**
 * Aufklappbare Broadcast-Historie: Klick auf eine Zeile lädt lazy das Detail
 * (Volltext + Link + Empfängerliste mit Gelesen-/Entfernt-Status pro User)
 * über GET /api/admin/broadcasts/[id]. Genau ein Eintrag offen (Accordion).
 */
export function BroadcastHistory({ history }: { history: HistoryEntry[] }) {
  const { t, locale } = useUiI18n();
  const [openId, setOpenId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, BroadcastDetail>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const df = (iso: string) => new Date(iso).toLocaleDateString(locale);

  const toggle = async (id: string) => {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    if (!details[id]) {
      setLoadingId(id);
      try {
        const res = await fetch(`/api/admin/broadcasts/${id}`);
        if (res.ok) {
          const json = await res.json();
          setDetails((d) => ({ ...d, [id]: json.data }));
        }
      } catch {
        // Detail bleibt leer — Zeile zeigt „konnte nicht geladen werden"
      } finally {
        setLoadingId(null);
      }
    }
  };

  if (history.length === 0) {
    return <EmptyState title={t('admin.broadcast.empty_title')} />;
  }

  return (
    <>
      {history.map((b) => {
        const open = openId === b.id;
        const detail = details[b.id];
        return (
          <div key={b.id}>
            <button
              type="button"
              onClick={() => toggle(b.id)}
              aria-expanded={open}
              className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-neutral-800/40 transition-colors"
            >
              <div className="min-w-0">
                <p className="text-white text-sm truncate max-w-[280px]" title={b.title}>
                  {b.title}
                </p>
                <p className="text-neutral-500 text-xs mt-0.5">
                  {df(b.createdAt)}
                  {b.expiresAt == null ? (
                    <> &middot; {t('admin.broadcast.no_expiry')}</>
                  ) : b.expired ? (
                    <> &middot; {t('admin.broadcast.badge_expired')}</>
                  ) : (
                    <> &middot; {t('admin.broadcast.expires_at', { date: df(b.expiresAt) })}</>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <Pill label={t('admin.broadcast.pill_read')} value={`${b.readCount}/${b.recipientCount}`} />
                <Pill label={t('admin.broadcast.pill_dismissed')} value={`${b.dismissedCount}`} />
                {b.expiresAt != null &&
                  (b.expired ? (
                    <Badge variant="neutral">{t('admin.broadcast.badge_expired')}</Badge>
                  ) : (
                    <Badge variant="accent">{t('admin.broadcast.badge_active')}</Badge>
                  ))}
                <span
                  className={`text-neutral-600 text-xs transition-transform ${open ? 'rotate-180' : ''}`}
                  aria-hidden
                >
                  ▼
                </span>
              </div>
            </button>

            {open && (
              <div className="px-4 pb-4 pt-1 bg-neutral-950/40">
                {loadingId === b.id && (
                  <p className="text-neutral-500 text-xs py-2">{t('common.loading')}</p>
                )}
                {!loadingId && !detail && (
                  <p className="text-neutral-500 text-xs py-2">{t('admin.broadcast.load_failed')}</p>
                )}
                {detail && (
                  <>
                    <p className="text-neutral-300 text-sm whitespace-pre-wrap mb-3">
                      {detail.content}
                    </p>
                    {detail.linkUrl && (
                      <p className="text-xs text-neutral-400 mb-3">
                        {t('admin.broadcast.detail_button_prefix')}{' '}
                        <span className="text-neutral-300">
                          {detail.linkLabel || t('admin.broadcast.placeholder_link_label')}
                        </span>{' '}
                        →{' '}
                        <a
                          href={detail.linkUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-blue-400 hover:underline break-all"
                        >
                          {detail.linkUrl}
                        </a>
                      </p>
                    )}
                    <p className="text-xs font-medium text-neutral-400 mb-1.5">
                      {t('admin.broadcast.recipients_count', {
                        count: detail.recipients.length.toLocaleString(locale),
                      })}
                    </p>
                    <div className="max-h-56 overflow-y-auto rounded-lg border border-neutral-800/60 divide-y divide-neutral-800/40">
                      {detail.recipients.map((r) => (
                        <div
                          key={r.userId}
                          className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs"
                        >
                          <span
                            className="text-neutral-300 truncate max-w-[320px]"
                            title={`${r.name} (${r.email})`}
                          >
                            {r.name} <span className="text-neutral-600">({r.email})</span>
                          </span>
                          <span className="shrink-0">
                            {r.dismissedAt ? (
                              <span className="text-neutral-500">{t('admin.broadcast.status_dismissed')}</span>
                            ) : r.readAt ? (
                              <span className="text-emerald-400">{t('admin.broadcast.status_read')}</span>
                            ) : (
                              <span className="text-amber-400">{t('admin.broadcast.status_unread')}</span>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
