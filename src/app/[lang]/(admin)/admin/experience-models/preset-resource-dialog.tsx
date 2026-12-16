'use client';

import { Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { useCallback, useEffect, useState } from 'react';
import {
  adminBumpViewerAssetsVersion,
  adminDeleteViewerExpressionPreset,
  adminListViewerExpressionPresets,
  adminUploadViewerExpressionPreset,
  type ViewerPresetFile,
} from '@/actions/admin/viewer-model-actions';
import { DeleteConfirmDialog } from '@/components/admin/delete-confirm-dialog';
import { Button } from '@/components/shadcn-ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shadcn-ui/dialog';
import type { ViewerModelAdmin } from '@/lib/model/viewer-model-types';

interface PresetResourceDialogProps {
  model: ViewerModelAdmin | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVersionChange: (slug: string, version: number) => void;
}

export function PresetResourceDialog({
  model,
  open,
  onOpenChange,
  onVersionChange,
}: PresetResourceDialogProps) {
  const prefix = model?.expressionPresetsPrefix ?? '';
  const [files, setFiles] = useState<ViewerPresetFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [presetToDelete, setPresetToDelete] = useState<ViewerPresetFile | null>(
    null
  );

  const loadFiles = useCallback(async () => {
    if (!model || !prefix) {
      setFiles([]);
      return;
    }
    setLoading(true);
    try {
      const result = await adminListViewerExpressionPresets(model.id, prefix);
      if (result.success) {
        setFiles(result.data);
      } else {
        toast.error(result.error);
      }
    } finally {
      setLoading(false);
    }
  }, [model, prefix]);

  useEffect(() => {
    if (open) void loadFiles();
  }, [open, loadFiles]);

  const bumpVersion = useCallback(async () => {
    if (!model) return;
    const result = await adminBumpViewerAssetsVersion(model.id);
    if (result.success) {
      onVersionChange(model.id, result.data);
      toast.success(`资源版本已更新为 v${result.data}`);
    } else {
      toast.error(result.error);
    }
  }, [model, onVersionChange]);

  const handleUpload = async (file: File) => {
    if (!model) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.set('prefix', prefix);
      formData.set('file', file);
      const result = await adminUploadViewerExpressionPreset(formData);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`已上传 ${result.data.name}`);
      await bumpVersion();
      await loadFiles();
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async () => {
    if (!model || !presetToDelete) return;
    setDeleting(true);
    try {
      const result = await adminDeleteViewerExpressionPreset(
        prefix,
        presetToDelete.key
      );
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success('预设已删除');
      setPresetToDelete(null);
      await bumpVersion();
      await loadFiles();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>表情预设资源 · {model?.name}</DialogTitle>
            <DialogDescription>
              目录：{prefix || '未配置 expressionPresetsPrefix'}
            </DialogDescription>
          </DialogHeader>

          {!prefix ? (
            <p className="text-muted-foreground py-4 text-sm">
              请先在「编辑模型」的兼容配置里填写表情预设目录（以 /
              结尾），保存后再上传 .anim。
            </p>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm">
                  <Upload className="h-4 w-4" />
                  {uploading ? '上传中…' : '上传 .anim'}
                  <input
                    type="file"
                    accept=".anim"
                    className="hidden"
                    disabled={uploading}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (file) void handleUpload(file);
                    }}
                  />
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void bumpVersion()}
                >
                  提升资源版本（当前 v{model?.assetsVersion ?? 0}）
                </Button>
                <span className="text-muted-foreground text-xs">
                  上传/删除会自动提升版本，也可手动提升
                </span>
              </div>

              <div className="max-h-72 overflow-auto rounded-md border">
                {loading ? (
                  <p className="text-muted-foreground p-4 text-sm">加载中…</p>
                ) : files.length === 0 ? (
                  <p className="text-muted-foreground p-4 text-sm">
                    目录下还没有 .anim 文件
                  </p>
                ) : (
                  <ul className="divide-y">
                    {files.map((file) => (
                      <li
                        key={file.key}
                        className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                      >
                        <div className="min-w-0">
                          <p className="truncate">{file.name}</p>
                          <p className="text-muted-foreground text-xs">
                            {(file.size / 1024).toFixed(1)} KB
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={deleting}
                          onClick={() => setPresetToDelete(file)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <DeleteConfirmDialog
        open={Boolean(presetToDelete)}
        onOpenChange={(next) => {
          if (!next) setPresetToDelete(null);
        }}
        title="删除预设文件"
        description={
          <>确定删除 “{presetToDelete?.name}” 吗？删除后资源版本会自动提升。</>
        }
        onConfirm={() => void handleDelete()}
        isDeleting={deleting}
      />
    </>
  );
}
