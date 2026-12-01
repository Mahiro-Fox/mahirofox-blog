import { redirect } from 'next/navigation';
import { requirePermission } from '@/lib/auth/permissions';
import CollectClient from './collect-client';

export default async function MovieCollectPage() {
  const permissionCheck = await requirePermission('movies:create');
  if (!permissionCheck.allowed) {
    redirect('/admin?toast=unauthorized&message=无权限访问影视采集');
  }

  return <CollectClient />;
}
