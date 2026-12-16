import { redirect } from 'next/navigation';
import { adminGetViewerModels } from '@/actions/admin/viewer-model-actions';
import { requirePermission } from '@/lib/auth/permissions';
import ViewerModelsClient from './viewer-models-client';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function ViewerModelsAdminPage() {
  const permissionCheck = await requirePermission('models:read');
  if (!permissionCheck.allowed) {
    redirect('/admin?toast=unauthorized&message=无权限访问预览器模型管理');
  }

  const result = await adminGetViewerModels();
  const initialModels = result.success ? result.data : [];
  const initialError = result.success ? undefined : result.error;

  return (
    <ViewerModelsClient
      initialModels={initialModels}
      initialError={initialError}
    />
  );
}
