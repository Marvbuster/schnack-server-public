'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useUiI18n } from '@/lib/i18n/ui/provider';
import type { UiKey } from '@/lib/i18n/ui';

// Dezente Inline-SVG-Icons (keine neue Dependency, 16x16, currentColor).
function Icon({ path }: { path: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="w-4 h-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

// Nav-Labels als i18n-Keys (Auflösung im Render via useUiI18n).
const NAV_ITEMS: { href: string; labelKey: UiKey; icon: string; external?: boolean }[] = [
  {
    href: '/admin',
    labelKey: 'admin.nav.dashboard',
    icon: 'M3 13h8V3H3v10Zm0 8h8v-6H3v6Zm10 0h8V11h-8v10Zm0-18v6h8V3h-8Z',
  },
  {
    href: '/admin/users',
    labelKey: 'admin.nav.users',
    icon: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm14 10v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  },
  {
    href: '/admin/invites',
    labelKey: 'admin.nav.invites',
    icon: 'M4 4h16v16H4V4Zm0 2 8 6 8-6',
  },
  {
    href: '/admin/broadcasts',
    labelKey: 'admin.nav.broadcast',
    icon: 'M3 11v2l7 3V8l-7 3Zm7 3 8 4V6l-8 5m8-5a3 3 0 0 1 0 6',
  },
  {
    // Standalone-HTML (Route-Handler, kein RSC) → als <a> gerendert,
    // damit Next-Link-Prefetch nicht gegen die Nicht-RSC-Antwort läuft.
    href: '/admin/docs',
    labelKey: 'admin.nav.docs',
    icon: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z',
    external: true,
  },
];

// Aktiv-Erkennung: exakter Match für /admin, sonst Prefix (z.B. /admin/users/new).
function isActive(pathname: string, href: string): boolean {
  if (href === '/admin') return pathname === '/admin';
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function AdminShell({ email, children }: { email: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useUiI18n();

  async function handleLogout() {
    await fetch('/api/admin/logout', { method: 'POST' });
    router.push('/admin-login');
  }

  return (
    <div className="h-screen overflow-hidden bg-neutral-950 text-white flex">
      {/* Sidebar — fest (steht über Content-Scroll) */}
      <aside className="w-56 shrink-0 h-full bg-neutral-900 border-r border-neutral-800 flex flex-col">
        <div className="px-4 py-5 border-b border-neutral-800">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-blue-600/20 text-blue-400 font-bold text-sm">
              S
            </span>
            <h1 className="text-base font-bold tracking-tight">Schnack Admin</h1>
          </div>
        </div>

        <nav className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-1">
          {NAV_ITEMS.map((item) => {
            const active = isActive(pathname, item.href);
            if (item.external) {
              return (
                <a
                  key={item.href}
                  href={item.href}
                  className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors text-neutral-400 hover:text-white hover:bg-neutral-800"
                >
                  <Icon path={item.icon} />
                  <span>{t(item.labelKey)}</span>
                </a>
              );
            }
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
                  active
                    ? 'bg-blue-600/20 text-blue-400 font-medium'
                    : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
                }`}
              >
                <Icon path={item.icon} />
                <span>{t(item.labelKey)}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-neutral-800">
          <p className="text-xs text-neutral-500 truncate mb-2" title={email}>
            {email}
          </p>
          <button
            onClick={handleLogout}
            className="inline-flex items-center gap-2 text-sm text-neutral-400 hover:text-white transition-colors"
          >
            <Icon path="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9" />
            {t('admin.nav.logout')}
          </button>
        </div>
      </aside>

      {/* Content — scrollt, Sidebar bleibt fest */}
      <main className="flex-1 min-w-0 h-full overflow-y-auto">
        <div className="p-8 max-w-[1400px]">{children}</div>
      </main>
    </div>
  );
}
