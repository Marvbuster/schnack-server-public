'use client';

import { useState, useEffect } from 'react';
import { useParams } from 'next/navigation';

export default function InvitePage() {
  const { code } = useParams<{ code: string }>();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [pageState, setPageState] = useState<'loading' | 'form' | 'error' | 'success'>('loading');

  useEffect(() => {
    fetch(`/api/invite/${code}`)
      .then((res) => res.json())
      .then((data) => {
        if (data.error) {
          setError(data.error);
          setPageState('error');
        } else {
          setEmail(data.data.email);
          setPageState('form');
        }
      })
      .catch(() => {
        setError('Verbindungsfehler');
        setPageState('error');
      });
  }, [code]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (password !== passwordConfirm) {
      setError('Passwörter stimmen nicht überein');
      return;
    }

    setLoading(true);

    try {
      const res = await fetch(`/api/invite/${code}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, password, passwordConfirm }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || 'Registrierung fehlgeschlagen');
        return;
      }

      setPageState('success');
    } catch {
      setError('Verbindungsfehler');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-neutral-950 p-4">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-bold text-white text-center mb-2">
          Schnack
        </h1>
        <p className="text-neutral-400 text-center mb-8">Du wurdest eingeladen</p>

        {pageState === 'loading' && (
          <p className="text-neutral-500 text-center">Einladung wird geladen...</p>
        )}

        {pageState === 'error' && (
          <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-sm rounded-lg px-4 py-3 text-center">
            {error}
          </div>
        )}

        {pageState === 'success' && (
          <div className="bg-green-500/10 border border-green-500/20 text-green-400 rounded-lg px-4 py-6 text-center">
            <p className="font-medium mb-2">Registrierung erfolgreich!</p>
            <p className="text-sm text-neutral-400">
              Öffne die Schnack App und melde dich mit<br />
              <span className="text-white">{email}</span> an.
            </p>
          </div>
        )}

        {pageState === 'form' && (
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-sm rounded-lg px-4 py-3">
                {error}
              </div>
            )}

            <div>
              <label className="block text-sm text-neutral-400 mb-1">E-Mail</label>
              <input
                type="email"
                value={email}
                disabled
                className="w-full px-3 py-2 bg-neutral-900/50 border border-neutral-800 rounded-lg text-neutral-500 cursor-not-allowed"
              />
            </div>

            <div>
              <label htmlFor="name" className="block text-sm text-neutral-400 mb-1">
                Dein Name
              </label>
              <input
                id="name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                autoFocus
                className="w-full px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500"
                placeholder="Wie sollen dich andere sehen?"
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-sm text-neutral-400 mb-1">
                Passwort
              </label>
              <input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500"
                placeholder="Min. 8 Zeichen, 1 Großbuchstabe, 1 Zahl"
              />
            </div>

            <div>
              <label htmlFor="passwordConfirm" className="block text-sm text-neutral-400 mb-1">
                Passwort wiederholen
              </label>
              <input
                id="passwordConfirm"
                type="password"
                value={passwordConfirm}
                onChange={(e) => setPasswordConfirm(e.target.value)}
                required
                className="w-full px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-lg text-white placeholder-neutral-600 focus:outline-none focus:border-blue-500"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-blue-600/50 text-white font-medium rounded-lg transition-colors"
            >
              {loading ? 'Registrieren...' : 'Registrieren'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
