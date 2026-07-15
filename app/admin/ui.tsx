import type { ReactNode } from 'react';
import { DEFAULT_LOCALE, type Locale } from '@/lib/i18n/locale';
import { tUi } from '@/lib/i18n/ui';

// ============================================================================
// Schnack Admin — Shared UI-Kit (Server Components, reine Präsentation)
// Kein 'use client', keine Hooks, keine Fetches. Alle Props serialisierbar.
// Styling-Tokens: bg-neutral-950/900, border-neutral-800, blue-600/500-Akzent.
//
// i18n: Präsentations-eigene Texte (Empty-States, aria-Labels) + Zahlenformate
// laufen über eine optionale `locale`-Prop (Default DE). Fachtexte (Titel,
// Labels, Badge-Inhalte) kommen weiter fertig übersetzt von den Aufrufern.
// ============================================================================

const num = (v: string | number, locale: Locale = DEFAULT_LOCALE): string =>
  typeof v === 'number' ? v.toLocaleString(locale) : v;

// ---------------------------------------------------------------------------
// 1.1 PageHeader
// ---------------------------------------------------------------------------
export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4 mb-6">
      <div>
        <h2 className="text-xl font-bold text-white">{title}</h2>
        {subtitle && <p className="text-sm text-neutral-500 mt-1">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1.2 Card
// ---------------------------------------------------------------------------
export function Card({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`bg-neutral-900 border border-neutral-800 rounded-xl ${className ?? ''}`}
    >
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1.3 StatTile
// ---------------------------------------------------------------------------
const HINT_TONE: Record<'default' | 'positive' | 'accent', string> = {
  default: 'text-neutral-500',
  positive: 'text-emerald-400',
  accent: 'text-blue-400',
};

export function StatTile({
  label,
  value,
  hint,
  tone = 'default',
  icon,
  locale = DEFAULT_LOCALE,
}: {
  label: string;
  value: string | number;
  hint?: string;
  tone?: 'default' | 'positive' | 'accent';
  icon?: ReactNode;
  locale?: Locale;
}) {
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <span className="text-sm text-neutral-400">{label}</span>
        {icon && <span className="text-neutral-600">{icon}</span>}
      </div>
      <span className="text-2xl font-bold text-white tabular-nums">{num(value, locale)}</span>
      {hint && <span className={`text-xs mt-1 ${HINT_TONE[tone]}`}>{hint}</span>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1.4 SectionHeader
// ---------------------------------------------------------------------------
export function SectionHeader({
  title,
  count,
  locale = DEFAULT_LOCALE,
}: {
  title: string;
  count?: number;
  locale?: Locale;
}) {
  return (
    <h3 className="text-sm font-semibold text-neutral-300 uppercase tracking-wide mb-3">
      {title}
      {count !== undefined && (
        <span className="text-neutral-500 font-normal">
          {' '}
          ({count.toLocaleString(locale)})
        </span>
      )}
    </h3>
  );
}

// ---------------------------------------------------------------------------
// 1.5 Badge + PlatformBadge
// ---------------------------------------------------------------------------
type BadgeVariant =
  | 'platform-ios'
  | 'platform-android'
  | 'platform-unknown'
  | 'role-admin'
  | 'role-user'
  | 'status-active'
  | 'status-inactive'
  | 'neutral'
  | 'accent';

const BADGE_VARIANT: Record<BadgeVariant, string> = {
  'platform-ios': 'bg-sky-500/15 text-sky-400',
  'platform-android': 'bg-emerald-500/15 text-emerald-400',
  'platform-unknown': 'bg-neutral-800 text-neutral-500',
  'role-admin': 'bg-purple-500/20 text-purple-400',
  'role-user': 'bg-neutral-800 text-neutral-400',
  'status-active': 'bg-emerald-500/15 text-emerald-400',
  'status-inactive': 'bg-red-500/15 text-red-400',
  neutral: 'bg-neutral-800 text-neutral-400',
  accent: 'bg-blue-500/15 text-blue-400',
};

export function Badge({
  variant,
  children,
}: {
  variant: BadgeVariant;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-medium whitespace-nowrap ${BADGE_VARIANT[variant]}`}
    >
      {children}
    </span>
  );
}

export function PlatformBadge({
  platform,
  label,
}: {
  platform: string | null;
  label?: string;
}) {
  if (platform === 'ios') {
    return <Badge variant="platform-ios">{label ?? 'iOS'}</Badge>;
  }
  if (platform === 'android') {
    return <Badge variant="platform-android">{label ?? 'Android'}</Badge>;
  }
  return <Badge variant="platform-unknown">{label ?? '—'}</Badge>;
}

// ---------------------------------------------------------------------------
// 1.6 OnlineDot
// ---------------------------------------------------------------------------
export function OnlineDot({
  online,
  locale = DEFAULT_LOCALE,
}: {
  online: boolean;
  locale?: Locale;
}) {
  return (
    <span
      className={
        online
          ? 'inline-block w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px] shadow-emerald-400/50'
          : 'inline-block w-2 h-2 rounded-full bg-neutral-700'
      }
      aria-label={tUi(locale, online ? 'admin.common.online' : 'admin.common.offline')}
    />
  );
}

// ---------------------------------------------------------------------------
// 1.7 Tabellen-Konventionen (Klassen-Konstanten gegen Drift)
// ---------------------------------------------------------------------------
export const TABLE_WRAP = 'overflow-x-auto';
export const TABLE = 'w-full text-sm min-w-[720px]';
export const THEAD_ROW = 'border-b border-neutral-800 text-left';
export const TH = 'px-4 py-3 font-medium text-neutral-400 text-xs uppercase tracking-wide';
export const TR =
  'border-b border-neutral-800/50 last:border-0 hover:bg-neutral-800/30 transition-colors';
export const TD = 'px-4 py-3 align-middle';

// ---------------------------------------------------------------------------
// 1.8 EmptyState
// ---------------------------------------------------------------------------
export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="text-center py-10">
      <p className="text-neutral-400 text-sm">{title}</p>
      {hint && <p className="text-neutral-600 text-xs mt-1">{hint}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1.9 BarChart (horizontale CSS-Balken)
// ---------------------------------------------------------------------------
export function BarChart({
  data,
  formatValue,
  locale = DEFAULT_LOCALE,
}: {
  data: { label: string; value: number }[];
  formatValue?: (v: number) => string;
  locale?: Locale;
}) {
  const fmt = formatValue ?? ((v: number) => v.toLocaleString(locale));
  const max = Math.max(1, ...data.map((d) => d.value));

  if (data.length === 0) {
    return <EmptyState title={tUi(locale, 'admin.common.no_data')} />;
  }

  return (
    <div className="flex flex-col gap-2.5">
      {data.map((d, i) => {
        const pct = Math.max(2, (d.value / max) * 100);
        return (
          <div key={`${d.label}-${i}`} className="flex items-center gap-3">
            <span
              className="w-28 shrink-0 text-xs text-neutral-400 truncate"
              title={d.label}
            >
              {d.label}
            </span>
            <div className="flex-1 h-2 rounded-full bg-neutral-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-blue-500"
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="w-12 text-right text-xs text-neutral-300 tabular-nums">
              {fmt(d.value)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1.10 VBarChart (vertikale CSS-Säulen)
// ---------------------------------------------------------------------------
export function VBarChart({
  data,
  locale = DEFAULT_LOCALE,
}: {
  data: { label: string; value: number; title?: string }[];
  locale?: Locale;
}) {
  const max = Math.max(1, ...data.map((d) => d.value));

  if (data.length === 0) {
    return <EmptyState title={tUi(locale, 'admin.common.no_data')} />;
  }

  return (
    <div className="flex items-end gap-1 h-32">
      {data.map((d, i) => {
        const pct = max ? (d.value / max) * 100 : 0;
        return (
          <div
            key={`${d.label}-${i}`}
            className="flex-1 flex flex-col items-center gap-1 group"
            title={d.title ?? `${d.label}: ${d.value.toLocaleString(locale)}`}
          >
            <div className="w-full flex items-end h-full">
              <div
                className="w-full rounded-t bg-blue-500/70 group-hover:bg-blue-400 transition-colors min-h-[2px]"
                style={{ height: `${pct}%` }}
              />
            </div>
            <span className="text-[10px] text-neutral-600">{d.label}</span>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1.11 Donut (CSS conic-gradient) + Palette
// ---------------------------------------------------------------------------
export const CHART_COLORS = [
  '#3b82f6',
  '#10b981',
  '#a855f7',
  '#f59e0b',
  '#ef4444',
  '#6b7280',
];

export function Donut({
  segments,
  size = 132,
  locale = DEFAULT_LOCALE,
}: {
  segments: { label: string; value: number; color: string }[];
  size?: number;
  locale?: Locale;
}) {
  const total = segments.reduce((s, seg) => s + seg.value, 0);

  if (total === 0) {
    return <EmptyState title={tUi(locale, 'admin.common.no_data')} />;
  }

  // Kumulierte Prozent-Stops für conic-gradient.
  let acc = 0;
  const stops = segments
    .map((seg) => {
      const start = (acc / total) * 100;
      acc += seg.value;
      const end = (acc / total) * 100;
      return `${seg.color} ${start}% ${end}%`;
    })
    .join(', ');

  return (
    <div className="flex items-center gap-5">
      <div
        className="relative shrink-0"
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <div
          className="w-full h-full rounded-full"
          style={{ background: `conic-gradient(${stops})` }}
        />
        <div className="absolute inset-[18%] rounded-full bg-neutral-900" />
      </div>
      <ul className="flex flex-col gap-1.5">
        {segments.map((seg, i) => (
          <li key={`${seg.label}-${i}`} className="flex items-center gap-2">
            <span
              className="w-2.5 h-2.5 rounded-sm shrink-0"
              style={{ background: seg.color }}
            />
            <span className="text-xs text-neutral-400">{seg.label}</span>
            <span className="text-xs text-neutral-300 tabular-nums">
              {seg.value.toLocaleString(locale)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
