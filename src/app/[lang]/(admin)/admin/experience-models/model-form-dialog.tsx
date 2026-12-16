'use client';

import { FileJson, Loader2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { useEffect, useState } from 'react';
import {
  adminCreateViewerModel,
  adminUpdateViewerModel,
  adminUploadViewerBundle,
} from '@/actions/admin/viewer-model-actions';
import { Button } from '@/components/shadcn-ui/button';
import { Checkbox } from '@/components/shadcn-ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shadcn-ui/dialog';
import { Input } from '@/components/shadcn-ui/input';
import {
  MAX_VIEWER_BUNDLE_SIZE,
  type ViewerModelAdmin,
  type ViewerModelInput,
} from '@/lib/model/viewer-model-types';
import { parseBundle } from '@/lib/unity-animator/bundle';

const SLUG_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

interface Draft {
  slug: string;
  name: string;
  url: string;
  bundleUrl: string;
  thumbnailUrl: string;
  assetsVersion: string;
  enabled: boolean;
  sortOrder: string;
}

interface BundleInfo {
  version: number;
  name: string;
  clips: number;
  params: number;
}

const emptyDraft = (): Draft => ({
  slug: '',
  name: '',
  url: '',
  bundleUrl: '',
  thumbnailUrl: '',
  assetsVersion: '0',
  enabled: true,
  sortOrder: '0',
});

const toDraft = (model: ViewerModelAdmin): Draft => ({
  slug: model.id,
  name: model.name,
  url: model.url,
  bundleUrl: model.bundleUrl ?? '',
  thumbnailUrl: model.thumbnailUrl ?? '',
  assetsVersion: String(model.assetsVersion ?? 0),
  enabled: model.enabled,
  sortOrder: String(model.sortOrder ?? 0),
});

/**
 * 检测各字段并组装保存参数，校验失败抛出可读错误。
 * 字符串字段始终显式下发（空串也发），确保编辑时可以清空可选字段。
 * url / bundleUrl 为必填，空值在此拦截。
 */
function buildPayload(draft: Draft): ViewerModelInput {
  const slug = draft.slug.trim();
  const name = draft.name.trim();
  const url = draft.url.trim();
  const bundleUrl = draft.bundleUrl.trim();
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error('slug 只能包含字母、数字、连字符和下划线（1-64 位）');
  }
  if (!name) throw new Error('请填写模型名称');
  if (!url) throw new Error('请填写 VRM 模型地址');
  if (!bundleUrl) throw new Error('请填写 Bundle 地址');

  const sortOrder = draft.sortOrder.trim() ? Number(draft.sortOrder) : 0;
  if (!Number.isFinite(sortOrder)) throw new Error('排序必须是数字');

  const assetsVersionText = draft.assetsVersion.trim();
  const assetsVersion = assetsVersionText ? Number(assetsVersionText) : 0;
  if (!Number.isInteger(assetsVersion) || assetsVersion < 0) {
    throw new Error('资源版本必须是非负整数');
  }

  return {
    slug,
    name,
    url,
    bundleUrl,
    thumbnailUrl: draft.thumbnailUrl.trim(),
    assetsVersion,
    enabled: draft.enabled,
    sortOrder,
  };
}

interface ModelFormDialogProps {
  open: boolean;
  model: ViewerModelAdmin | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void> | void;
}

export function ModelFormDialog({
  open,
  model,
  onOpenChange,
  onSaved,
}: ModelFormDialogProps) {
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [bundleFile, setBundleFile] = useState<File | null>(null);
  const [bundleInfo, setBundleInfo] = useState<BundleInfo | null>(null);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [bundleUploading, setBundleUploading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(model ? toDraft(model) : emptyDraft());
    setSaving(false);
    setBundleFile(null);
    setBundleInfo(null);
    setBundleError(null);
    setBundleUploading(false);
  }, [open, model]);

  const updateDraft = (patch: Partial<Draft>) =>
    setDraft((prev) => ({ ...prev, ...patch }));

  const handleBundleFile = async (file: File) => {
    setBundleFile(null);
    setBundleInfo(null);
    setBundleError(null);
    if (!file.name.toLowerCase().endsWith('.json')) {
      setBundleError('只允许选择 .json 格式的 bundle');
      return;
    }
    if (file.size > MAX_VIEWER_BUNDLE_SIZE) {
      setBundleError(
        `bundle 文件不能超过 ${MAX_VIEWER_BUNDLE_SIZE / 1024 / 1024}MB`
      );
      return;
    }
    try {
      const text = await file.text();
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error('bundle 不是合法的 JSON');
      }
      // parseBundle 会补齐默认字段，校验用独立副本以保留原始字段
      const parsed = parseBundle(raw);
      setBundleFile(file);
      setBundleInfo({
        version: parsed.version,
        name: parsed.avatar.name || '未命名',
        clips: Object.keys(parsed.clips).length,
        params: Array.isArray(parsed.params) ? parsed.params.length : 0,
      });
    } catch (error) {
      setBundleError(
        error instanceof Error ? error.message : 'bundle 校验失败'
      );
    }
  };

  const handleUploadBundle = async () => {
    const slug = draft.slug.trim();
    if (!SLUG_PATTERN.test(slug)) {
      toast.error('请先填写合法的 slug，再上传 bundle');
      return;
    }
    const modelUrl = draft.url.trim();
    if (!modelUrl) {
      toast.error('请先填写 VRM 模型地址，再上传 bundle');
      return;
    }
    if (!bundleFile) return;

    setBundleUploading(true);
    try {
      const formData = new FormData();
      formData.set('slug', slug);
      formData.set('url', modelUrl);
      formData.set('file', bundleFile);
      const result = await adminUploadViewerBundle(formData);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      updateDraft({ bundleUrl: result.data.url });
      toast.success('Bundle 已上传，avatar.vrm 已对齐模型地址并回填 URL');
    } finally {
      setBundleUploading(false);
    }
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    let payload: ViewerModelInput;
    try {
      payload = buildPayload(draft);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '表单填写有误');
      return;
    }

    setSaving(true);
    try {
      if (model) {
        const { slug: _slug, ...updates } = payload;
        const result = await adminUpdateViewerModel(model.id, updates);
        if (!result.success) {
          toast.error(result.error);
          return;
        }
        toast.success('模型已更新');
      } else {
        const result = await adminCreateViewerModel(payload);
        if (!result.success) {
          toast.error(result.error);
          return;
        }
        toast.success('模型已创建');
      }
      await onSaved();
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const busy = saving || bundleUploading;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{model ? '编辑模型' : '添加模型'}</DialogTitle>
          <DialogDescription>
            slug 创建后不可修改；主资源配置 VRM 地址与 Animator Bundle，资源版本由后台手动维护。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={handleSave}
          className="max-h-[75vh] space-y-4 overflow-auto p-1"
        >
          <fieldset disabled={saving} className="space-y-4">
            <div>
              <h3 className="mb-2 text-sm font-semibold">基础信息</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium">
                    slug（对外 id）*
                  </label>
                  <Input
                    value={draft.slug}
                    onChange={(e) => updateDraft({ slug: e.target.value })}
                    placeholder="kipfel"
                    disabled={Boolean(model)}
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium">
                    名称 *
                  </label>
                  <Input
                    value={draft.name}
                    onChange={(e) => updateDraft({ name: e.target.value })}
                    placeholder="Kipfel"
                    required
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-sm font-medium">
                    VRM 模型地址 *
                  </label>
                  <Input
                    value={draft.url}
                    onChange={(e) => updateDraft({ url: e.target.value })}
                    placeholder="/uploads/model/kipfel/kipfel.vrm"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium">
                    缩略图地址
                  </label>
                  <Input
                    value={draft.thumbnailUrl}
                    onChange={(e) =>
                      updateDraft({ thumbnailUrl: e.target.value })
                    }
                    placeholder="可选"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium">
                    排序值
                  </label>
                  <Input
                    value={draft.sortOrder}
                    onChange={(e) => updateDraft({ sortOrder: e.target.value })}
                    placeholder="0"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium">
                    资源版本
                  </label>
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    value={draft.assetsVersion}
                    onChange={(e) =>
                      updateDraft({ assetsVersion: e.target.value })
                    }
                    placeholder="0"
                  />
                  <p className="text-muted-foreground mt-1 text-xs">
                    非负整数（含 0），前台加载远程 bundle
                    与模型时会带上该版本参数。
                  </p>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={draft.enabled}
                    onCheckedChange={(checked) =>
                      updateDraft({ enabled: checked === true })
                    }
                  />
                  前台展示（启用）
                </label>
              </div>
            </div>

            <div className="space-y-3 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Animator Bundle 资源</h3>
                <span className="text-muted-foreground text-xs">
                  必填 · 约 2–6MB
                </span>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium">
                  Bundle 地址 *
                </label>
                <Input
                  value={draft.bundleUrl}
                  onChange={(e) => updateDraft({ bundleUrl: e.target.value })}
                  placeholder="/uploads/model/kipfel/bundle/bundle-xxx.json"
                  required
                />
              </div>
              <div className="space-y-2 rounded-md border border-dashed p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm">
                    <FileJson className="h-4 w-4" />
                    {bundleUploading ? '上传中…' : '选择本地 bundle.json'}
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      disabled={saving || bundleUploading}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        if (file) void handleBundleFile(file);
                      }}
                    />
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!bundleFile || busy}
                    onClick={() => void handleUploadBundle()}
                  >
                    {bundleUploading ? (
                      <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                    ) : (
                      <Upload className="mr-1 h-4 w-4" />
                    )}
                    对齐 avatar.vrm 并上传
                  </Button>
                </div>
                <p className="text-muted-foreground text-xs">
                  选择文件后复用 parseBundle 校验 v6–10；上传时把 avatar.vrm
                  对齐上方 VRM 地址，其余字段原样保留，成功后自动回填 Bundle
                  地址。
                </p>
                {bundleError && (
                  <p className="text-destructive text-xs">{bundleError}</p>
                )}
                {bundleInfo && (
                  <div className="bg-muted/50 rounded-md p-2 text-xs">
                    已校验 v{bundleInfo.version} · {bundleInfo.name} · 片段{' '}
                    {bundleInfo.clips} · 参数 {bundleInfo.params}
                  </div>
                )}
              </div>
            </div>
          </fieldset>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              取消
            </Button>
            <Button type="submit" disabled={busy}>
              {saving ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : null}
              {model ? '保存' : '创建'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
