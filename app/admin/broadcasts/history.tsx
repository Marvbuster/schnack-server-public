'use client';

import { useState } from 'react';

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

/**
 * Aufklappbare Broadcast-Historie: Klick auf eine Zeile lädt lazy das Detail
 * (Volltext + Link + Empfängerliste mit Gelesen-/Entfernt-Status pro User)
 * über GET /api/admin/broadcasts/[id]. Genau ein Eintrag offen (Accordion).
 */
export function BroadcastHistory({ history }: { history: HistoryEntry[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, BroadcastDetail>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);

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
    return <p className="text-neutral-500 text-center py-8 text-sm">Noch keine Ankündigungen.</p>;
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
              className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-800/40 transition-colors"
            >
              <div className="min-w-0">
                <p className="text-white text-sm truncate">{b.title}</p>
                <p className="text-neutral-500 text-xs mt-0.5">
                  {new Date(b.createdAt).toLocaleDateString('de-DE')}
                  {b.expiresAt == null ? (
                    <> &middot; Kein Ablauf</>
                  ) : b.expired ? (
                    <> &middot; Abgelaufen</>
                  ) : (
                    <> &middot; Läuft ab: {new Date(b.expiresAt).toLocaleDateString('de-DE')}</>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs text-neutral-400">
                  Gelesen {b.readCount}/{b.recipientCount}
                </span>
                <span className="text-xs text-neutral-500">Entfernt {b.dismissedCount}</span>
                {b.expiresAt != null && (
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full ${
                      b.expired ? 'bg-neutral-800 text-neutral-500' : 'bg-green-500/20 text-green-400'
                    }`}
                  >
                    {b.expired ? 'Abgelaufen' : 'Aktiv'}
                  </span>
                )}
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
                  <p className="text-neutral-500 text-xs py-2">Lade …</p>
                )}
                {!loadingId && !detail && (
                  <p className="text-neutral-500 text-xs py-2">Konnte nicht geladen werden.</p>
                )}
                {detail && (
                  <>
                    <p className="text-neutral-300 text-sm whitespace-pre-wrap mb-3">
                      {detail.content}
                    </p>
                    {detail.linkUrl && (
                      <p className="text-xs text-neutral-400 mb-3">
                        Button: <span className="text-neutral-300">{detail.linkLabel || 'Mehr erfahren'}</span>{' '}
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
                      Empfänger ({detail.recipients.length})
                    </p>
                    <div className="max-h-56 overflow-y-auto rounded-lg border border-neutral-800/60 divide-y divide-neutral-800/40">
                      {detail.recipients.map((r) => (
                        <div
                          key={r.userId}
                          className="flex items-center justify-between px-3 py-1.5 text-xs"
                        >
                          <span className="text-neutral-300 truncate">
                            {r.name} <span className="text-neutral-600">({r.email})</span>
                          </span>
                          <span className="shrink-0 ml-3">
                            {r.dismissedAt ? (
                              <span className="text-neutral-500">Entfernt</span>
                            ) : r.readAt ? (
                              <span className="text-green-400">Gelesen</span>
                            ) : (
                              <span className="text-amber-400">Ungelesen</span>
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
