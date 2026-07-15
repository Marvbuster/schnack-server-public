import Link from 'next/link';
import { DEFAULT_LOCALE, type Locale } from '@/lib/i18n/locale';
import { tUi } from '@/lib/i18n/ui';

// Ellipsis-Fenster: immer erste + letzte Seite, plus ±span um die aktuelle,
// Lücken werden zu „…" zusammengefasst. Skaliert auf beliebig viele Seiten.
function pageWindow(current: number, total: number, span = 1): (number | 'gap')[] {
  const wanted = new Set<number>([1, total]);
  for (let p = current - span; p <= current + span; p++) {
    if (p >= 1 && p <= total) wanted.add(p);
  }
  const sorted = [...wanted].sort((a, b) => a - b);
  const out: (number | 'gap')[] = [];
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) out.push('gap');
    out.push(p);
    prev = p;
  }
  return out;
}

const BTN = 'min-w-9 h-9 px-2.5 inline-flex items-center justify-center rounded-lg text-sm transition-colors';
const IDLE = 'bg-neutral-900 border border-neutral-800 text-neutral-400 hover:text-white hover:border-neutral-600';
const ACTIVE = 'bg-blue-600 border border-blue-600 text-white font-medium';
const OFF = 'bg-neutral-900/40 border border-neutral-800/40 text-neutral-700 pointer-events-none';

export function Pagination({
  page,
  totalPages,
  makeHref,
  locale = DEFAULT_LOCALE,
}: {
  page: number;
  totalPages: number;
  makeHref: (p: number) => string;
  locale?: Locale;
}) {
  if (totalPages <= 1) return null;
  const items = pageWindow(page, totalPages);

  return (
    <nav className="flex items-center justify-between gap-4 mt-4 flex-wrap">
      <p className="text-xs text-neutral-500">
        {tUi(locale, 'admin.pagination.page_of', { page, total: totalPages })}
      </p>
      <div className="flex items-center gap-1.5">
        {page > 1 ? (
          <Link href={makeHref(page - 1)} className={`${BTN} ${IDLE}`} aria-label={tUi(locale, 'admin.pagination.prev')}>‹</Link>
        ) : (
          <span className={`${BTN} ${OFF}`} aria-hidden="true">‹</span>
        )}

        {items.map((it, i) =>
          it === 'gap' ? (
            <span key={`gap-${i}`} className="px-1 text-neutral-600 select-none">…</span>
          ) : (
            <Link key={it} href={makeHref(it)} className={`${BTN} ${it === page ? ACTIVE : IDLE}`}>
              {it}
            </Link>
          )
        )}

        {page < totalPages ? (
          <Link href={makeHref(page + 1)} className={`${BTN} ${IDLE}`} aria-label={tUi(locale, 'admin.pagination.next')}>›</Link>
        ) : (
          <span className={`${BTN} ${OFF}`} aria-hidden="true">›</span>
        )}
      </div>
    </nav>
  );
}
