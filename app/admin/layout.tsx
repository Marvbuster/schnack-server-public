import { requireAdmin } from '@/lib/admin-auth';
import { getUiLocale } from '@/lib/i18n/ui/server';
import { UiI18nProvider } from '@/lib/i18n/ui/provider';
import { AdminShell } from './shell';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  const locale = await getUiLocale();
  return (
    <UiI18nProvider locale={locale}>
      <AdminShell email={admin.email}>{children}</AdminShell>
    </UiI18nProvider>
  );
}
