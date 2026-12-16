'use client';

import {
  ChevronDown,
  FileJson,
  Loader2,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  adminCreateViewerModel,
  adminUpdateViewerModel,
  adminUploadViewerAnimation,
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
import { Textarea } from '@/components/shadcn-ui/textarea';
import {
  MAX_VIEWER_BUNDLE_SIZE,
  type ViewerAnimation,
  type ViewerModelAdmin,
  type ViewerModelInput,
  type ViewerModelUpdate,
  type ViewerPart,
} from '@/lib/experience/viewer-model-types';
import { parseBundle } from '@/lib/unity-animator/bundle';

const SLUG_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

interface AnimationDraft {
  _key: string;
  name: string;
  url: string;
  /** JSON 文本，留空表示不配置 */
  expressions: string;
  /** JSON 文本，留空表示不配置 */
  boneRotations: string;
}

interface Draft {
  slug: string;
  name: string;
  url: string;
  bundleUrl: string;
  thumbnailUrl: string;
  rotationY: string;
  pivotNode: string;
  interactiveChains: string;
  /** 部件 JSON 文本 */
  parts: string;
  animations: AnimationDraft[];
  expressionPresetsUrl: string;
  expressionPresetsPrefix: string;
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
  rotationY: '',
  pivotNode: 'Hips',
  interactiveChains: '',
  parts: '[]',
  animations: [],
  expressionPresetsUrl: '',
  expressionPresetsPrefix: '',
  enabled: true,
  sortOrder: '0',
});

const createAnimationDraft = (): AnimationDraft => ({
  _key: crypto.randomUUID(),
  name: '',
  url: '',
  expressions: '',
  boneRotations: '',
});

const toAnimationDraft = (animation: ViewerAnimation): AnimationDraft => ({
  _key: crypto.randomUUID(),
  name: animation.name,
  url: animation.url,
  expressions: animation.expressions
    ? JSON.stringify(animation.expressions, null, 2)
    : '',
  boneRotations: animation.boneRotations
    ? JSON.stringify(animation.boneRotations, null, 2)
    : '',
});

const toDraft = (model: ViewerModelAdmin): Draft => ({
  slug: model.id,
  name: model.name,
  url: model.url,
  bundleUrl: model.bundleUrl ?? '',
  thumbnailUrl: model.thumbnailUrl ?? '',
  rotationY: model.rotationY === undefined ? '' : String(model.rotationY),
  pivotNode: model.pivotNode ?? '',
  interactiveChains: (model.interactiveChains ?? []).join(', '),
  parts: JSON.stringify(model.parts ?? [], null, 2),
  animations: (model.animations ?? []).map(toAnimationDraft),
  expressionPresetsUrl: model.expressionPresetsUrl ?? '',
  expressionPresetsPrefix: model.expressionPresetsPrefix ?? '',
  enabled: model.enabled,
  sortOrder: String(model.sortOrder ?? 0),
});

function hasLegacyConfig(model: ViewerModelAdmin): boolean {
  return Boolean(
    model.rotationY !== undefined ||
      model.pivotNode ||
      model.interactiveChains?.length ||
      model.parts?.length ||
      model.animations?.length ||
      model.expressionPresetsUrl ||
      model.expressionPresetsPrefix
  );
}

/** 解析 JSON 文本字段；空文本返回 fallback */
function parseJson<T>(label: string, text: string, fallback: T): T {
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(`${label} 不是合法的 JSON`);
  }
}

/** 把草稿里的动画行转成接口结构，空行直接丢弃 */
function buildAnimations(rows: AnimationDraft[]): ViewerAnimation[] {
  return rows
    .filter((row) => row.name.trim() && row.url.trim())
    .map((row) => {
      const expressions = parseJson<Record<string, number> | undefined>(
        '表情权重',
        row.expressions,
        undefined
      );
      const boneRotations = parseJson<
        Record<string, [number, number, number]> | undefined
      >('骨骼旋转', row.boneRotations, undefined);
      return {
        name: row.name.trim(),
        url: row.url.trim(),
        ...(expressions ? { expressions } : {}),
        ...(boneRotations ? { boneRotations } : {}),
      };
    });
}

/**
 * 检测各字段并组装保存参数，校验失败抛出可读错误。
 * 字符串字段始终显式下发（空串也发），确保编辑时可以清空可选字段。
 */
function buildPayload(draft: Draft): ViewerModelInput {
  const slug = draft.slug.trim();
  const name = draft.name.trim();
  const url = draft.url.trim();
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error('slug 只能包含字母、数字、连字符和下划线（1-64 位）');
  }
  if (!name) throw new Error('请填写模型名称');
  if (!url) throw new Error('请填写 VRM 模型地址');

  const rotationYText = draft.rotationY.trim();
  const rotationY = rotationYText ? Number(rotationYText) : null;
  if (rotationY !== null && !Number.isFinite(rotationY)) {
    throw new Error('rotationY 必须是数字');
  }
  const sortOrder = draft.sortOrder.trim() ? Number(draft.sortOrder) : 0;
  if (!Number.isFinite(sortOrder)) throw new Error('排序必须是数字');

  return {
    slug,
    name,
    url,
    bundleUrl: draft.bundleUrl.trim(),
    thumbnailUrl: draft.thumbnailUrl.trim(),
    rotationY,
    pivotNode: draft.pivotNode.trim(),
    interactiveChains: draft.interactiveChains
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean),
    parts: parseJson<ViewerPart[]>('部件配置', draft.parts, []),
    animations: buildAnimations(draft.animations),
    expressionPresetsUrl: draft.expressionPresetsUrl.trim(),
    expressionPresetsPrefix: draft.expressionPresetsPrefix.trim(),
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
  const [showCompat, setShowCompat] = useState(false);
  const [uploadingRow, setUploadingRow] = useState<string | null>(null);
  const [bundleFile, setBundleFile] = useState<File | null>(null);
  const [bundleInfo, setBundleInfo] = useState<BundleInfo | null>(null);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [bundleUploading, setBundleUploading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(model ? toDraft(model) : emptyDraft());
    setShowCompat(model ? hasLegacyConfig(model) : false);
    setSaving(false);
    setUploadingRow(null);
    setBundleFile(null);
    setBundleInfo(null);
    setBundleError(null);
    setBundleUploading(false);
  }, [open, model]);

  const updateDraft = (patch: Partial<Draft>) =>
    setDraft((prev) => ({ ...prev, ...patch }));

  const updateAnimation = (index: number, patch: Partial<AnimationDraft>) =>
    setDraft((prev) => ({
      ...prev,
      animations: prev.animations.map((row, i) =>
        i === index ? { ...row, ...patch } : row
      ),
    }));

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
      try {
        JSON.parse(text);
      } catch {
        throw new Error('bundle 不是合法的 JSON');
      }
      // parseBundle 会补齐默认字段，校验用独立副本以保留原始字段
      const parsed = parseBundle(JSON.parse(text));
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

  const handleUploadAnimation = async (index: number, file: File) => {
    const slug = draft.slug.trim();
    if (!SLUG_PATTERN.test(slug)) {
      toast.error('请先填写合法的 slug，再上传动画');
      return;
    }
    const rowKey = draft.animations[index]?._key ?? file.name;
    setUploadingRow(rowKey);
    try {
      const formData = new FormData();
      formData.set('slug', slug);
      formData.set('file', file);
      const result = await adminUploadViewerAnimation(formData);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      updateAnimation(index, {
        url: result.data.url,
        name: draft.animations[index]?.name.trim() || result.data.name,
      });
      toast.success('动画已上传');
    } finally {
      setUploadingRow(null);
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
        const result = await adminUpdateViewerModel(
          model.id,
          updates as ViewerModelUpdate
        );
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
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{model ? '编辑模型' : '添加模型'}</DialogTitle>
          <DialogDescription>
            slug 创建后不可修改；主资源配置 VRM 地址与 Animator Bundle，旧
            VRMA / 部件 / 预设收在兼容配置中。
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
                  可选 · 约 2–6MB
                </span>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium">
                  Bundle 地址
                </label>
                <Input
                  value={draft.bundleUrl}
                  onChange={(e) => updateDraft({ bundleUrl: e.target.value })}
                  placeholder="/uploads/model/kipfel/bundle/bundle-xxx.json"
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
                  选择文件后复用 parseBundle 校验 v6–10；上传时把
                  avatar.vrm 对齐上方 VRM 地址，其余字段原样保留，成功后自动回填
                  Bundle 地址。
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

            <div className="rounded-lg border">
              <button
                type="button"
                className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium"
                onClick={() => setShowCompat((prev) => !prev)}
              >
                <span>
                  兼容配置（旧 VRMA / 部件 / 预设）
                  {model && hasLegacyConfig(model) ? (
                    <span className="text-muted-foreground ml-2 text-xs font-normal">
                      已保留旧配置
                    </span>
                  ) : null}
                </span>
                <ChevronDown
                  className={`h-4 w-4 transition-transform ${
                    showCompat ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {showCompat && (
                <div className="space-y-4 border-t p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-sm font-medium">
                        rotationY
                      </label>
                      <Input
                        value={draft.rotationY}
                        onChange={(e) =>
                          updateDraft({ rotationY: e.target.value })
                        }
                        placeholder="不填自动判断（留空保存会清空）"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium">
                        圆心节点
                      </label>
                      <Input
                        value={draft.pivotNode}
                        onChange={(e) =>
                          updateDraft({ pivotNode: e.target.value })
                        }
                        placeholder="Hips"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-sm font-medium">
                        互动骨链前缀（逗号分隔）
                      </label>
                      <Input
                        value={draft.interactiveChains}
                        onChange={(e) =>
                          updateDraft({ interactiveChains: e.target.value })
                        }
                        placeholder="Tail, Ear, Hair"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-sm font-medium">
                        表情预设 JSON 地址
                      </label>
                      <Input
                        value={draft.expressionPresetsUrl}
                        onChange={(e) =>
                          updateDraft({ expressionPresetsUrl: e.target.value })
                        }
                        placeholder="与下面的目录二选一"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-sm font-medium">
                        表情预设目录（以 / 结尾）
                      </label>
                      <Input
                        value={draft.expressionPresetsPrefix}
                        onChange={(e) =>
                          updateDraft({
                            expressionPresetsPrefix: e.target.value,
                          })
                        }
                        placeholder="uploads/model/kipfel/expression-presets/"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-sm font-medium">
                      部件配置（JSON）
                    </label>
                    <Textarea
                      value={draft.parts}
                      onChange={(e) => updateDraft({ parts: e.target.value })}
                      rows={4}
                      className="font-mono text-xs"
                      placeholder='[{"id":"Item_Bag","nodes":["Item_Bag"]}]'
                    />
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">
                        动画列表（旧 VRMA）
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          updateDraft({
                            animations: [
                              ...draft.animations,
                              createAnimationDraft(),
                            ],
                          })
                        }
                      >
                        <Plus className="mr-1 h-4 w-4" />
                        添加动画
                      </Button>
                    </div>
                    {draft.animations.length === 0 ? (
                      <p className="text-muted-foreground text-xs">
                        还没有动画，可添加后上传 .vrma。
                      </p>
                    ) : (
                      draft.animations.map((animation, index) => (
                        <div
                          key={animation._key}
                          className="space-y-2 rounded-md border p-3"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              className="w-32"
                              value={animation.name}
                              onChange={(e) =>
                                updateAnimation(index, {
                                  name: e.target.value,
                                })
                              }
                              placeholder="按钮名称"
                            />
                            <Input
                              className="min-w-48 flex-1"
                              value={animation.url}
                              onChange={(e) =>
                                updateAnimation(index, { url: e.target.value })
                              }
                              placeholder="动画地址"
                            />
                            <label className="text-muted-foreground inline-flex cursor-pointer items-center gap-1 text-xs">
                              <Upload className="h-3.5 w-3.5" />
                              {uploadingRow === animation._key
                                ? '上传中…'
                                : '.vrma'}
                              <input
                                type="file"
                                accept=".vrma"
                                className="hidden"
                                disabled={uploadingRow === animation._key}
                                onChange={(event) => {
                                  const file = event.target.files?.[0];
                                  event.target.value = '';
                                  if (file) {
                                    void handleUploadAnimation(index, file);
                                  }
                                }}
                              />
                            </label>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                updateDraft({
                                  animations: draft.animations.filter(
                                    (_, i) => i !== index
                                  ),
                                })
                              }
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <Textarea
                              value={animation.expressions}
                              onChange={(e) =>
                                updateAnimation(index, {
                                  expressions: e.target.value,
                                })
                              }
                              rows={2}
                              className="font-mono text-xs"
                              placeholder='表情权重 JSON，如 {"blink":1}'
                            />
                            <Textarea
                              value={animation.boneRotations}
                              onChange={(e) =>
                                updateAnimation(index, {
                                  boneRotations: e.target.value,
                                })
                              }
                              rows={2}
                              className="font-mono text-xs"
                              placeholder='骨骼旋转 JSON，如 {"Hair_Back.001":[0,0,0]}'
                            />
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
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
