import { getUiLocale } from '@/lib/i18n/ui/server';
import { UiI18nProvider } from '@/lib/i18n/ui/provider';

// Eigener Provider für die Admin-Login-Seite (liegt außerhalb von app/admin/,
// bekommt daher keinen Provider von dessen Layout). Locale = Browser-Sprache
// (specs/i18n.md §4.3, kein Umschalter).
export default async function AdminLoginLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await getUiLocale();
  return <UiI18nProvider locale={locale}>{children}</UiI18nProvider>;
}
