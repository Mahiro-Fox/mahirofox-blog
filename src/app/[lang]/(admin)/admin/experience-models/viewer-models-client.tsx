'use client';

import { Edit, FolderCog, Plus, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  adminBumpViewerAssetsVersion,
  adminCreateViewerModel,
  adminDeleteViewerExpressionPreset,
  adminDeleteViewerModel,
  adminGetViewerModels,
  adminListViewerExpressionPresets,
  adminUpdateViewerModel,
  adminUploadViewerAnimation,
  adminUploadViewerExpressionPreset,
  type ViewerPresetFile,
} from '@/actions/admin/viewer-model-actions';
import {
  AdminPageLayout,
  createAddAction,
  createRefreshAction,
} from '@/components/admin/admin-page-layout';
import { DeleteConfirmDialog } from '@/components/admin/delete-confirm-dialog';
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
import type {
  ViewerAnimation,
  ViewerModelAdmin,
  ViewerModelInput,
  ViewerModelUpdate,
  ViewerPart,
} from '@/lib/experience/viewer-model-types';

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

const SLUG_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const emptyDraft = (): Draft => ({
  slug: '',
  name: '',
  url: '',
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

/** 检测各字段并组装保存参数，校验失败抛出可读错误 */
function buildPayload(draft: Draft): ViewerModelInput {
  const slug = draft.slug.trim();
  const name = draft.name.trim();
  const url = draft.url.trim();
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error('slug 只能包含字母、数字、连字符和下划线（1-64 位）');
  }
  if (!name) throw new Error('请填写模型名称');
  if (!url) throw new Error('请填写模型地址');

  const rotationY = draft.rotationY.trim()
    ? Number(draft.rotationY)
    : undefined;
  if (rotationY !== undefined && Number.isNaN(rotationY)) {
    throw new Error('rotationY 必须是数字');
  }
  const sortOrder = draft.sortOrder.trim() ? Number(draft.sortOrder) : 0;
  if (Number.isNaN(sortOrder)) throw new Error('排序必须是数字');

  return {
    slug,
    name,
    url,
    thumbnailUrl: draft.thumbnailUrl.trim() || undefined,
    rotationY,
    pivotNode: draft.pivotNode.trim() || undefined,
    interactiveChains: draft.interactiveChains
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean),
    parts: parseJson<ViewerPart[]>('部件配置', draft.parts, []),
    animations: buildAnimations(draft.animations),
    expressionPresetsUrl: draft.expressionPresetsUrl.trim() || undefined,
    expressionPresetsPrefix:
      draft.expressionPresetsPrefix.trim() || undefined,
    enabled: draft.enabled,
    sortOrder,
  };
}

// === 预设资源管理 ===

function ResourceDialog({
  model,
  open,
  onOpenChange,
  onVersionChange,
}: {
  model: ViewerModelAdmin | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVersionChange: (slug: string, version: number) => void;
}) {
  const prefix = model?.expressionPresetsPrefix ?? '';
  const [files, setFiles] = useState<ViewerPresetFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [presetToDelete, setPresetToDelete] = useState<ViewerPresetFile | null>(
    null
  );

  const loadFiles = useCallback(async () => {
    if (!model || !prefix) {
      setFiles([]);
      return;
    }
    setLoading(true);
    const result = await adminListViewerExpressionPresets(model.id, prefix);
    if (result.success) {
      setFiles(result.data);
    } else {
      toast.error(result.error);
    }
    setLoading(false);
  }, [model, prefix]);

  useEffect(() => {
    if (open) void loadFiles();
  }, [open, loadFiles]);

  const bumpVersion = async () => {
    if (!model) return;
    const result = await adminBumpViewerAssetsVersion(model.id);
    if (result.success) {
      onVersionChange(model.id, result.data);
      toast.success(`资源版本已更新为 v${result.data}`);
    } else {
      toast.error(result.error);
    }
  };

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
              请先在「编辑模型」里填写表情预设目录（以 / 结尾），保存后再上传 .anim。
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
        isDeleting={false}
      />
    </>
  );
}

// === 主页面 ===

export default function ViewerModelsClient({
  initialModels,
}: {
  initialModels: ViewerModelAdmin[];
}) {
  const [models, setModels] = useState(initialModels);
  const [loading, setLoading] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ViewerModelAdmin | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ViewerModelAdmin | null>(
    null
  );
  const [deleting, setDeleting] = useState(false);
  const [resourceModel, setResourceModel] = useState<ViewerModelAdmin | null>(
    null
  );
  const [uploadingRow, setUploadingRow] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    const result = await adminGetViewerModels();
    if (result.success) {
      setModels(result.data);
    } else {
      toast.error(result.error);
    }
    setLoading(false);
  }, []);

  const openCreate = () => {
    setEditing(null);
    setDraft(emptyDraft());
    setFormOpen(true);
  };

  const openEdit = (model: ViewerModelAdmin) => {
    setEditing(model);
    setDraft(toDraft(model));
    setFormOpen(true);
  };

  const updateDraft = (patch: Partial<Draft>) =>
    setDraft((prev) => ({ ...prev, ...patch }));

  const updateAnimation = (index: number, patch: Partial<AnimationDraft>) =>
    setDraft((prev) => ({
      ...prev,
      animations: prev.animations.map((row, i) =>
        i === index ? { ...row, ...patch } : row
      ),
    }));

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
      if (editing) {
        const { slug: _slug, ...updates } = payload;
        const result = await adminUpdateViewerModel(
          editing.id,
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
      setFormOpen(false);
      await reload();
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (model: ViewerModelAdmin) => {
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

  return (
    <>
      <AdminPageLayout
        title="预览器模型管理"
        description={`共 ${models.length} 个模型 · 前台按排序值升序展示启用的模型`}
        actions={[
          createRefreshAction(() => void reload(), loading),
          createAddAction(openCreate, '添加模型'),
        ]}
      >
        {models.length === 0 ? (
          <p className="text-muted-foreground py-8 text-center">
            暂无模型，点击「添加模型」开始配置
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {models.map((model) => (
              <div key={model.id} className="space-y-3 rounded-lg border p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate font-medium">{model.name}</h3>
                      <span className="text-muted-foreground bg-muted rounded-full px-2 py-0.5 text-xs">
                        {model.id}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {model.enabled ? '启用' : '停用'}
                      </span>
                    </div>
                    <p className="text-muted-foreground mt-1 truncate text-xs">
                      {model.url}
                    </p>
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
                    onClick={() => void toggleEnabled(model)}
                  >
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

      {/* 编辑 / 新增表单 */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{editing ? '编辑模型' : '添加模型'}</DialogTitle>
            <DialogDescription>
              slug 创建后不可修改；台词（animations）可直接上传 .vrma 自动填充地址。
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={handleSave}
            className="max-h-[75vh] space-y-4 overflow-auto p-1"
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium">
                  slug（对外 id）*
                </label>
                <Input
                  value={draft.slug}
                  onChange={(e) => updateDraft({ slug: e.target.value })}
                  placeholder="kipfel"
                  disabled={Boolean(editing)}
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium">名称 *</label>
                <Input
                  value={draft.name}
                  onChange={(e) => updateDraft({ name: e.target.value })}
                  placeholder="Kipfel"
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-sm font-medium">
                  模型地址 *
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
                  onChange={(e) => updateDraft({ thumbnailUrl: e.target.value })}
                  placeholder="可选"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium">
                  rotationY
                </label>
                <Input
                  value={draft.rotationY}
                  onChange={(e) => updateDraft({ rotationY: e.target.value })}
                  placeholder="不填自动判断"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium">
                  圆心节点
                </label>
                <Input
                  value={draft.pivotNode}
                  onChange={(e) => updateDraft({ pivotNode: e.target.value })}
                  placeholder="Hips"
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
                    updateDraft({ expressionPresetsPrefix: e.target.value })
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
                <span className="text-sm font-medium">动画列表</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    updateDraft({
                      animations: [...draft.animations, createAnimationDraft()],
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
                          updateAnimation(index, { name: e.target.value })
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
                        {uploadingRow === animation._key ? '上传中…' : '.vrma'}
                        <input
                          type="file"
                          accept=".vrma"
                          className="hidden"
                          disabled={uploadingRow === animation._key}
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            if (file) void handleUploadAnimation(index, file);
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

            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={draft.enabled}
                onCheckedChange={(checked) =>
                  updateDraft({ enabled: checked === true })
                }
              />
              前台展示（启用）
            </label>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setFormOpen(false)}
                disabled={saving}
              >
                取消
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> : null}
                {editing ? '保存' : '创建'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ResourceDialog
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
            prev && prev.id === slug ? { ...prev, assetsVersion: version } : prev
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
          <>确定删除模型 “{deleteTarget?.name}” 吗？此操作不会删除 R2 上的模型与动画文件。</>
        }
        onConfirm={() => void handleDelete()}
        isDeleting={deleting}
      />
    </>
  );
}
