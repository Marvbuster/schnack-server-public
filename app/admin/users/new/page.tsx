'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useUiI18n } from '@/lib/i18n/ui/provider';

export default function AdminNewUserPage() {
  const router = useRouter();
  const { t } = useUiI18n();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || t('admin.common.create_failed'));
        return;
      }

      router.push('/admin/users');
    } catch {
      setError(t('admin.common.connection_error'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <h2 className="text-xl font-bold mb-6">{t('admin.users.new_title')}</h2>

      <form onSubmit={handleSubmit} className="max-w-md space-y-4">
        {error && (
          <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-sm rounded-lg px-4 py-3">
            {error}
          </div>
        )}

        <div>
          <label htmlFor="name" className="block text-sm text-neutral-400 mb-1">
            {t('admin.common.name')}
          </label>
          <input
            id="name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            autoFocus
            className="w-full px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div>
          <label htmlFor="email" className="block text-sm text-neutral-400 mb-1">
            {t('admin.common.email')}
          </label>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="w-full px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div>
          <label htmlFor="password" className="block text-sm text-neutral-400 mb-1">
            {t('admin.common.password')}
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="w-full px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500"
            placeholder={t('admin.common.password_rules')}
          />
        </div>

        <div className="flex gap-3">
          <button
            type="submit"
            disabled={loading}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-blue-600/50 text-white text-sm font-medium rounded-lg transition-colors"
          >
            {loading ? t('admin.common.creating') : t('admin.users.create_button')}
          </button>
          <button
            type="button"
            onClick={() => router.push('/admin/users')}
            className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 text-sm rounded-lg transition-colors"
          >
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </div>
  );
}
