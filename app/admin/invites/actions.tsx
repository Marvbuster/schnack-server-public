'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useUiI18n } from '@/lib/i18n/ui/provider';

export function InviteForm() {
  const router = useRouter();
  const { t } = useUiI18n();
  const [email, setEmail] = useState('');
  const [ttlDays, setTtlDays] = useState(14);
  const [error, setError] = useState('');
  const [inviteUrl, setInviteUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setInviteUrl('');
    setLoading(true);

    try {
      const res = await fetch('/api/admin/invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, ttlDays }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || t('admin.common.create_failed'));
        return;
      }

      setInviteUrl(data.data.url);
      setEmail('');
      router.refresh();
    } catch {
      setError(t('admin.common.connection_error'));
    } finally {
      setLoading(false);
    }
  }

  async function copyLink() {
    await navigator.clipboard.writeText(inviteUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div>
      <form onSubmit={handleSubmit} className="flex gap-2">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          placeholder={t('admin.invites.email_placeholder')}
          className="flex-1 px-3 py-2 bg-neutral-800 border border-neutral-700 rounded-lg text-white placeholder-neutral-500 text-sm focus:outline-none focus:border-blue-500"
        />
        <select
          value={ttlDays}
          onChange={(e) => setTtlDays(Number(e.target.value))}
          aria-label={t('admin.invites.validity')}
          className="px-3 py-2 bg-neutral-800 border border-neutral-700 rounded-lg text-white text-sm focus:outline-none focus:border-blue-500"
        >
          <option value={7}>{t('admin.invites.days_option', { count: 7 })}</option>
          <option value={14}>{t('admin.invites.days_option', { count: 14 })}</option>
          <option value={30}>{t('admin.invites.days_option', { count: 30 })}</option>
          <option value={60}>{t('admin.invites.days_option', { count: 60 })}</option>
        </select>
        <button
          type="submit"
          disabled={loading}
          className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-blue-600/50 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
        >
          {loading ? t('admin.common.creating') : t('admin.users.invite_button')}
        </button>
      </form>

      {error && (
        <p className="text-red-400 text-sm mt-2">{error}</p>
      )}

      {inviteUrl && (
        <div className="mt-3 p-3 bg-neutral-800 rounded-lg">
          <p className="text-xs text-neutral-400 mb-1">{t('admin.invites.link_created_label')}</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 text-sm text-blue-400 break-all">{inviteUrl}</code>
            <button
              onClick={copyLink}
              className="px-3 py-1 bg-neutral-700 hover:bg-neutral-600 text-white text-xs rounded transition-colors whitespace-nowrap"
            >
              {copied ? t('admin.common.copied') : t('common.copy')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function InviteActions({ invite }: { invite: { id: string; code: string } }) {
  const router = useRouter();
  const { t } = useUiI18n();
  const [loading, setLoading] = useState(false);

  async function copyLink() {
    const url = `${window.location.origin}/invite/${invite.code}`;
    await navigator.clipboard.writeText(url);
  }

  async function handleRevoke() {
    if (!confirm(t('admin.invites.revoke_confirm'))) return;
    setLoading(true);
    await fetch(`/api/admin/invites/${invite.id}`, { method: 'DELETE' });
    router.refresh();
    setLoading(false);
  }

  return (
    <div className="flex gap-1">
      <button
        onClick={copyLink}
        className="text-xs px-2 py-1 rounded bg-neutral-800 text-neutral-300 hover:text-white transition-colors"
      >
        {t('admin.invites.link_button')}
      </button>
      <button
        onClick={handleRevoke}
        disabled={loading}
        className="text-xs px-2 py-1 rounded bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors disabled:opacity-50"
      >
        {t('admin.invites.revoke')}
      </button>
    </div>
  );
}
