'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

interface User {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  role: string;
}

export function UserActions({ user }: { user: User }) {
  const router = useRouter();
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
    if (!confirm(`"${user.name}" wirklich löschen? Alle Daten werden entfernt.`)) return;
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
        Bearbeiten
      </button>
      <button
        onClick={toggleActive}
        disabled={loading}
        className="text-xs px-2 py-1 rounded bg-neutral-800 text-neutral-300 hover:text-white transition-colors disabled:opacity-50"
      >
        {user.isActive ? 'Deaktivieren' : 'Aktivieren'}
      </button>
      <button
        onClick={handleDelete}
        disabled={loading}
        className="text-xs px-2 py-1 rounded bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors disabled:opacity-50"
      >
        Löschen
      </button>

      {editing && <EditUserModal user={user} onClose={() => setEditing(false)} />}
    </div>
  );
}

// MARK: - Edit Modal (E-Mail + Passwort zurücksetzen)

function EditUserModal({ user, onClose }: { user: User; onClose: () => void }) {
  const router = useRouter();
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
      setError('Keine Änderungen — E-Mail oder neues Passwort angeben.');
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
        setError(data.error || 'Speichern fehlgeschlagen');
        return;
      }
      router.refresh();
      onClose();
    } catch {
      setError('Verbindungsfehler');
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
          <h3 className="text-lg font-bold text-white">Benutzer bearbeiten</h3>
          <p className="text-xs text-neutral-500 mt-1">{user.name}</p>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-sm rounded-lg px-4 py-3">
            {error}
          </div>
        )}

        <div>
          <label htmlFor="edit-email" className="block text-sm text-neutral-400 mb-1">
            E-Mail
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
            Neues Passwort
          </label>
          <input
            id="edit-password"
            type="text"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            placeholder="Leer lassen = unverändert"
            className="w-full px-3 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500"
          />
          <p className="text-xs text-neutral-600 mt-1">
            Min. 8 Zeichen, 1 Großbuchstabe, 1 Zahl
          </p>
        </div>

        <div className="flex gap-3 pt-1">
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-blue-600/50 text-white text-sm font-medium rounded-lg transition-colors"
          >
            {saving ? 'Speichern…' : 'Speichern'}
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 text-sm rounded-lg transition-colors disabled:opacity-50"
          >
            Abbrechen
          </button>
        </div>
      </form>
    </div>
  );
}
