'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useUiI18n } from '@/lib/i18n/ui/provider';
import type { UiKey } from '@/lib/i18n/ui';

interface AdminUser {
  id: string;
  name: string;
  email: string;
}

// TTL-Dropdown (Spec §4): Ohne Ablauf / 24 h / 3 Tage / 7 Tage / 30 Tage.
// Labels als i18n-Keys (Auflösung im Render via useUiI18n).
const TTL_OPTIONS: { labelKey: UiKey; hours: number | null }[] = [
  { labelKey: 'admin.broadcast.ttl_none', hours: null },
  { labelKey: 'admin.broadcast.ttl_24h', hours: 24 },
  { labelKey: 'admin.broadcast.ttl_3d', hours: 72 },
  { labelKey: 'admin.broadcast.ttl_7d', hours: 168 },
  { labelKey: 'admin.broadcast.ttl_30d', hours: 720 },
];

const inputClass =
  'w-full px-3 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500 text-sm';

export function BroadcastForm() {
  const router = useRouter();
  const { t } = useUiI18n();

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkLabel, setLinkLabel] = useState('');
  const [ttlHours, setTtlHours] = useState<number | null>(null);

  const [audience, setAudience] = useState<'all' | 'select'>('all');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  // Userliste nur laden, wenn „Auswählen" aktiv ist (Datenquelle: Admin-Users-Endpoint).
  useEffect(() => {
    if (audience !== 'select') return;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    fetch(`/api/admin/users?${params.toString()}`, { signal: controller.signal })
      .then((res) => res.json())
      .then((data) => setUsers(data?.data?.users ?? []))
      .catch(() => {});
    return () => controller.abort();
  }, [audience, search]);

  function toggleUser(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();
    if (!trimmedTitle || !trimmedContent) {
      setError(t('admin.broadcast.error_required'));
      return;
    }
    if (linkUrl.trim() && !linkUrl.trim().startsWith('https://')) {
      setError(t('admin.broadcast.error_https'));
      return;
    }
    if (audience === 'select' && selectedIds.size === 0) {
      setError(t('admin.broadcast.error_no_recipient'));
      return;
    }

    const recipientLabel =
      audience === 'all'
        ? t('admin.broadcast.audience_all_label')
        : t('admin.broadcast.audience_count', { count: selectedIds.size });
    if (!confirm(t('admin.broadcast.send_confirm', { recipient: recipientLabel }))) return;

    const body: Record<string, unknown> = {
      title: trimmedTitle,
      content: trimmedContent,
    };
    if (linkUrl.trim()) body.linkUrl = linkUrl.trim();
    if (linkLabel.trim()) body.linkLabel = linkLabel.trim();
    if (ttlHours != null) body.ttlHours = ttlHours;
    if (audience === 'select') body.userIds = Array.from(selectedIds);

    setSending(true);
    try {
      const res = await fetch('/api/admin/broadcasts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || t('admin.broadcast.send_failed'));
        return;
      }
      // Formular zurücksetzen + Historie neu laden.
      setTitle('');
      setContent('');
      setLinkUrl('');
      setLinkLabel('');
      setTtlHours(null);
      setAudience('all');
      setSelectedIds(new Set());
      setSearch('');
      router.refresh();
    } catch {
      setError(t('admin.common.connection_error'));
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-sm rounded-lg px-4 py-3">
          {error}
        </div>
      )}

      <div>
        <label className="block text-sm text-neutral-400 mb-1">{t('admin.common.title')}</label>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={120}
          placeholder={t('admin.broadcast.placeholder_title')}
          className={inputClass}
        />
      </div>

      <div>
        <label className="block text-sm text-neutral-400 mb-1">{t('admin.broadcast.label_text')}</label>
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          maxLength={4000}
          rows={4}
          placeholder={t('admin.broadcast.placeholder_content')}
          className={inputClass}
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm text-neutral-400 mb-1">{t('admin.broadcast.label_link_url')}</label>
          <input
            type="text"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="https://…"
            className={inputClass}
          />
        </div>
        <div>
          <label className="block text-sm text-neutral-400 mb-1">{t('admin.broadcast.label_link_label')}</label>
          <input
            type="text"
            value={linkLabel}
            onChange={(e) => setLinkLabel(e.target.value)}
            placeholder={t('admin.broadcast.placeholder_link_label')}
            className={inputClass}
          />
        </div>
      </div>

      <div>
        <label className="block text-sm text-neutral-400 mb-1">{t('admin.broadcast.label_ttl')}</label>
        <select
          value={ttlHours == null ? '' : String(ttlHours)}
          onChange={(e) => setTtlHours(e.target.value === '' ? null : Number(e.target.value))}
          className={inputClass}
        >
          {TTL_OPTIONS.map((opt) => (
            <option key={opt.labelKey} value={opt.hours == null ? '' : String(opt.hours)}>
              {t(opt.labelKey)}
            </option>
          ))}
        </select>
      </div>

      {/* Empfänger */}
      <div>
        <label className="block text-sm text-neutral-400 mb-2">{t('admin.broadcast.label_recipients')}</label>
        <div className="flex gap-4 mb-2">
          <label className="flex items-center gap-2 text-sm text-neutral-300">
            <input
              type="radio"
              name="audience"
              checked={audience === 'all'}
              onChange={() => setAudience('all')}
            />
            {t('admin.broadcast.audience_all')}
          </label>
          <label className="flex items-center gap-2 text-sm text-neutral-300">
            <input
              type="radio"
              name="audience"
              checked={audience === 'select'}
              onChange={() => setAudience('select')}
            />
            {t('admin.broadcast.audience_select')}
          </label>
        </div>

        {audience === 'select' && (
          <div className="border border-neutral-800 rounded-lg p-3 bg-neutral-950">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('admin.users.search_placeholder')}
              className={`${inputClass} mb-2`}
            />
            <p className="text-xs text-neutral-600 mb-2">{t('admin.broadcast.selected_count', { count: selectedIds.size })}</p>
            <div className="max-h-56 overflow-y-auto divide-y divide-neutral-800/50">
              {users.map((u) => (
                <label
                  key={u.id}
                  className="flex items-center gap-3 py-2 cursor-pointer text-sm"
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.has(u.id)}
                    onChange={() => toggleUser(u.id)}
                  />
                  <span className="text-white">{u.name}</span>
                  <span className="text-neutral-500 text-xs">{u.email}</span>
                </label>
              ))}
              {users.length === 0 && (
                <p className="text-neutral-600 text-xs py-2">{t('admin.broadcast.no_users')}</p>
              )}
            </div>
          </div>
        )}
      </div>

      <button
        type="submit"
        disabled={sending}
        className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-blue-600/50 text-white text-sm font-medium rounded-lg transition-colors"
      >
        {sending ? t('admin.common.sending') : t('admin.broadcast.send_button')}
      </button>
    </form>
  );
}
