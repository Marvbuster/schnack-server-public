'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useUiI18n } from '@/lib/i18n/ui/provider';

interface User {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  role: string;
}

export function UserActions({ user }: { user: User }) {
  const router = useRouter();
  const { t } = useUiI18n();
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);

  async function toggleActive() {
    setLoading(true);
    await fetch(`/api/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !user.isActive }),
    });
    router.refresh();
    setLoading(false);
  }

  async function handleDelete() {
    if (!confirm(t('admin.users.delete_confirm', { name: user.name }))) return;
    setLoading(true);
    await fetch(`/api/admin/users/${user.id}`, { method: 'DELETE' });
    router.refresh();
    setLoading(false);
  }

  return (
    <div className="flex gap-2 justify-end">
      <button
        onClick={() => setEditing(true)}
        disabled={loading}
        className="text-xs px-2 py-1 rounded bg-neutral-800 text-neutral-300 hover:text-white transition-colors disabled:opacity-50"
      >
        {t('common.edit')}
      </button>
      <button
        onClick={toggleActive}
        disabled={loading}
        className="text-xs px-2 py-1 rounded bg-neutral-800 text-neutral-300 hover:text-white transition-colors disabled:opacity-50"
      >
        {t(user.isActive ? 'admin.users.deactivate' : 'admin.users.activate')}
      </button>
      <button
        onClick={handleDelete}
        disabled={loading}
        className="text-xs px-2 py-1 rounded bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors disabled:opacity-50"
      >
        {t('common.delete')}
      </button>

      {editing && <EditUserModal user={user} onClose={() => setEditing(false)} />}
    </div>
  );
}

// MARK: - Edit Modal (E-Mail + Passwort zurücksetzen)

function EditUserModal({ user, onClose }: { user: User; onClose: () => void }) {
  const router = useRouter();
  const { t } = useUiI18n();
  const [email, setEmail] = useState(user.email);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    const body: Record<string, string> = {};
    const trimmedEmail = email.trim();
    if (trimmedEmail && trimmedEmail !== user.email) body.email = trimmedEmail;
    if (password) body.password = password;

    if (Object.keys(body).length === 0) {
      setError(t('admin.users.edit_no_changes'));
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/admin/users/${user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || t('admin.users.save_failed'));
        return;
      }
      router.refresh();
      onClose();
    } catch {
      setError(t('admin.common.connection_error'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md space-y-4 bg-neutral-900 border border-neutral-800 rounded-xl p-6 text-left"
      >
        <div>
          <h3 className="text-lg font-bold text-white">{t('admin.users.edit_title')}</h3>
          <p className="text-xs text-neutral-500 mt-1">{user.name}</p>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-sm rounded-lg px-4 py-3">
            {error}
          </div>
        )}

        <div>
          <label htmlFor="edit-email" className="block text-sm text-neutral-400 mb-1">
            {t('admin.common.email')}
          </label>
          <input
            id="edit-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full px-3 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div>
          <label htmlFor="edit-password" className="block text-sm text-neutral-400 mb-1">
            {t('admin.users.new_password')}
          </label>
          <input
            id="edit-password"
            type="text"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            placeholder={t('admin.users.password_unchanged_hint')}
            className="w-full px-3 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500"
          />
          <p className="text-xs text-neutral-600 mt-1">
            {t('admin.common.password_rules')}
          </p>
        </div>

        <div className="flex gap-3 pt-1">
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-blue-600/50 text-white text-sm font-medium rounded-lg transition-colors"
          >
            {saving ? t('admin.common.saving') : t('common.save')}
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 text-sm rounded-lg transition-colors disabled:opacity-50"
          >
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </div>
  );
}
