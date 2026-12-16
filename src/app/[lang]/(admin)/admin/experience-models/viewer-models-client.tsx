'use client';

import { Edit, FolderCog, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useCallback, useState } from 'react';
import {
  adminDeleteViewerModel,
  adminGetViewerModels,
  adminUpdateViewerModel,
} from '@/actions/admin/viewer-model-actions';
import {
  AdminPageLayout,
  createAddAction,
  createRefreshAction,
} from '@/components/admin/admin-page-layout';
import { DeleteConfirmDialog } from '@/components/admin/delete-confirm-dialog';
import { Badge } from '@/components/shadcn-ui/badge';
import { Button } from '@/components/shadcn-ui/button';
import type { ViewerModelAdmin } from '@/lib/model/viewer-model-types';
import { ModelFormDialog } from './model-form-dialog';
import { PresetResourceDialog } from './preset-resource-dialog';

interface ViewerModelsClientProps {
  initialModels: ViewerModelAdmin[];
  initialError?: string;
}

export default function ViewerModelsClient({
  initialModels,
  initialError,
}: ViewerModelsClientProps) {
  const [models, setModels] = useState(initialModels);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ViewerModelAdmin | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ViewerModelAdmin | null>(
    null
  );
  const [deleting, setDeleting] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [resourceModel, setResourceModel] = useState<ViewerModelAdmin | null>(
    null
  );

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const result = await adminGetViewerModels();
      if (result.success) {
        setModels(result.data);
        setError(null);
      } else {
        setError(result.error);
        toast.error(result.error);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (model: ViewerModelAdmin) => {
    setEditing(model);
    setFormOpen(true);
  };

  const toggleEnabled = async (model: ViewerModelAdmin) => {
    setTogglingId(model.id);
    try {
      const result = await adminUpdateViewerModel(model.id, {
        enabled: !model.enabled,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setModels((prev) =>
        prev.map((item) => (item.id === model.id ? result.data : item))
      );
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const result = await adminDeleteViewerModel(deleteTarget.id);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success('模型已删除');
      setDeleteTarget(null);
      await reload();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <AdminPageLayout
        title="预览器模型管理"
        description={`共 ${models.length} 个模型 · 前台按排序值升序展示启用的模型`}
        loading={loading && models.length === 0 && !error}
        actions={[
          createRefreshAction(() => void reload(), loading),
          createAddAction(openCreate, '添加模型'),
        ]}
      >
        {error && (
          <div className="border-destructive/40 bg-destructive/10 mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
            <span className="text-destructive">加载失败：{error}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void reload()}
              disabled={loading}
            >
              {loading ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="mr-1 h-4 w-4" />
              )}
              重试
            </Button>
          </div>
        )}

        {models.length === 0 ? (
          <p className="text-muted-foreground py-8 text-center">
            {error ? '暂无可显示的模型' : '暂无模型，点击「添加模型」开始配置'}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {models.map((model) => (
              <div key={model.id} className="space-y-3 rounded-lg border p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate font-medium">{model.name}</h3>
                      <span className="text-muted-foreground bg-muted rounded-full px-2 py-0.5 text-xs">
                        {model.id}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {model.enabled ? '启用' : '停用'}
                      </span>
                      <Badge
                        variant={model.bundleUrl ? 'default' : 'secondary'}
                      >
                        {model.bundleUrl ? '已配 Bundle' : '仅 VRM'}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground mt-1 truncate text-xs">
                      VRM：{model.url}
                    </p>
                    {model.bundleUrl && (
                      <p className="text-muted-foreground mt-1 truncate text-xs">
                        Bundle：{model.bundleUrl}
                      </p>
                    )}
                    <p className="text-muted-foreground mt-1 text-xs">
                      动画 {model.animations?.length ?? 0} · 部件{' '}
                      {model.parts?.length ?? 0} · 预设版本 v
                      {model.assetsVersion}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={togglingId === model.id}
                    onClick={() => void toggleEnabled(model)}
                  >
                    {togglingId === model.id ? (
                      <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                    ) : null}
                    {model.enabled ? '停用' : '启用'}
                  </Button>
                </div>

                <div className="flex flex-wrap gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => openEdit(model)}
                  >
                    <Edit className="mr-1 h-4 w-4" />
                    编辑
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setResourceModel(model)}
                  >
                    <FolderCog className="mr-1 h-4 w-4" />
                    预设资源
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setDeleteTarget(model)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </AdminPageLayout>

      <ModelFormDialog
        open={formOpen}
        model={editing}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) setEditing(null);
        }}
        onSaved={reload}
      />

      <PresetResourceDialog
        model={resourceModel}
        open={Boolean(resourceModel)}
        onOpenChange={(open) => {
          if (!open) setResourceModel(null);
        }}
        onVersionChange={(slug, version) => {
          setModels((prev) =>
            prev.map((item) =>
              item.id === slug ? { ...item, assetsVersion: version } : item
            )
          );
          setResourceModel((prev) =>
            prev && prev.id === slug
              ? { ...prev, assetsVersion: version }
              : prev
          );
        }}
      />

      <DeleteConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="删除模型"
        description={
          <>
            确定删除模型 “{deleteTarget?.name}” 吗？此操作不会删除 R2
            上的模型与动画文件。
          </>
        }
        onConfirm={() => void handleDelete()}
        isDeleting={deleting}
      />
    </>
  );
}
