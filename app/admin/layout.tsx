import { requireAdmin } from '@/lib/admin-auth';
import { AdminShell } from './shell';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  return <AdminShell email={admin.email}>{children}</AdminShell>;
}
