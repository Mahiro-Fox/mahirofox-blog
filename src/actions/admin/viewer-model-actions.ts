'use server';

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { goFetch, withGoAuth } from '@/lib/integrations/go-api';
import {
  MAX_VIEWER_BUNDLE_SIZE,
  type ViewerModel,
  type ViewerModelAdmin,
  type ViewerModelInput,
  type ViewerModelUpdate,
} from '@/lib/model/viewer-model-types';
import { putUploadFile, uploadFileExists } from '@/lib/storage/uploads';
import { parseBundle } from '@/lib/unity-animator/bundle';
import {
  withActionPermission,
  type ActionResponse,
} from '@/utils/action-response';
import { createLogger } from '@/utils/logger';
import { getErrorMessage } from '@/utils/utils';

const logger = createLogger('ViewerModelActions');

const ADMIN_MODELS_API = '/api/admin/viewer-models';

// === 公开读取 ===

/** 前台读取启用的模型列表；接口失败返回 null，由页面展示失败状态与重试 */
export async function getPublicViewerModels(): Promise<ViewerModel[] | null> {
  try {
    return await goFetch<ViewerModel[]>('/api/viewer-models');
  } catch (error) {
    logger.error('获取预览器模型失败', error);
    return null;
  }
}

// === 管理端 CRUD ===

function assertAssetsVersion(value: unknown): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error('资源版本必须是非负整数');
  }
}

export async function adminGetViewerModels(): Promise<
  ActionResponse<ViewerModelAdmin[]>
> {
  return withActionPermission('models:read', async (_user, ctx) => {
    try {
      const data = await goFetch<ViewerModelAdmin[]>(
        ADMIN_MODELS_API,
        withGoAuth(ctx)
      );
      return { success: true, data };
    } catch (error) {
      logger.error('获取预览器模型列表失败', error);
      return {
        success: false,
        error: getErrorMessage(error, '获取模型列表失败'),
      };
    }
  });
}

export async function adminCreateViewerModel(
  input: ViewerModelInput
): Promise<ActionResponse<ViewerModelAdmin>> {
  return withActionPermission(
    'models:create',
    async (user, ctx) => {
      try {
        if (!input.url.trim()) throw new Error('请填写 VRM 模型地址');
        if (!input.bundleUrl.trim()) throw new Error('请填写 Bundle 地址');
        assertAssetsVersion(input.assetsVersion);
        const data = await goFetch<ViewerModelAdmin>(
          ADMIN_MODELS_API,
          withGoAuth(ctx, { method: 'POST', body: JSON.stringify(input) })
        );
        logger.info('创建预览器模型成功', {
          slug: input.slug,
          userId: user.id,
        });
        revalidatePath('/', 'layout');
        return { success: true, data };
      } catch (error) {
        logger.error('创建预览器模型失败', error, { slug: input.slug });
        return { success: false, error: getErrorMessage(error, '创建失败') };
      }
    },
    { rateLimitKey: 'viewer-models' }
  );
}

export async function adminUpdateViewerModel(
  slug: string,
  input: ViewerModelUpdate
): Promise<ActionResponse<ViewerModelAdmin>> {
  return withActionPermission(
    'models:update',
    async (user, ctx) => {
      try {
        if (input.url !== undefined && !input.url.trim()) {
          throw new Error('请填写 VRM 模型地址');
        }
        if (input.bundleUrl !== undefined && !input.bundleUrl.trim()) {
          throw new Error('请填写 Bundle 地址');
        }
        assertAssetsVersion(input.assetsVersion);
        const data = await goFetch<ViewerModelAdmin>(
          `${ADMIN_MODELS_API}/${encodeURIComponent(slug)}`,
          withGoAuth(ctx, { method: 'PUT', body: JSON.stringify(input) })
        );
        logger.info('更新预览器模型成功', { slug, userId: user.id });
        revalidatePath('/', 'layout');
        return { success: true, data };
      } catch (error) {
        logger.error('更新预览器模型失败', error, { slug });
        return { success: false, error: getErrorMessage(error, '更新失败') };
      }
    },
    { rateLimitKey: 'viewer-models' }
  );
}

export async function adminDeleteViewerModel(
  slug: string
): Promise<ActionResponse<void>> {
  return withActionPermission(
    'models:delete',
    async (user, ctx) => {
      try {
        await goFetch(
          `${ADMIN_MODELS_API}/${encodeURIComponent(slug)}`,
          withGoAuth(ctx, { method: 'DELETE', parseJson: false })
        );
        logger.info('删除预览器模型成功', { slug, userId: user.id });
        revalidatePath('/', 'layout');
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('删除预览器模型失败', error, { slug });
        return { success: false, error: getErrorMessage(error, '删除失败') };
      }
    },
    { rateLimitKey: 'viewer-models' }
  );
}

// === 上传 ===

function assertSlug(value: FormDataEntryValue | null): string {
  const slug = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(slug)) {
    throw new Error('模型 slug 不合法');
  }
  return slug;
}

/**
 * 上传 Animator Bundle：校验 v6–10，把 avatar.vrm 对齐填写的 VRM 地址后原样保留其他字段，
 * 写入 uploads/model/<slug>/bundle/ 下的唯一文件名，避免覆盖旧资源。
 */
export async function adminUploadViewerBundle(
  formData: FormData
): Promise<ActionResponse<{ url: string; name: string }>> {
  return withActionPermission(
    'models:upload',
    async (user) => {
      try {
        const slug = assertSlug(formData.get('slug'));
        const modelUrlValue = formData.get('url');
        const modelUrl =
          typeof modelUrlValue === 'string' ? modelUrlValue.trim() : '';
        if (!modelUrl) throw new Error('请先填写 VRM 模型地址');
        if (modelUrl.length > 2048) throw new Error('模型地址过长');

        const fileValue = formData.get('file');
        if (!(fileValue instanceof File)) throw new Error('没有提供文件');
        if (!fileValue.name.toLowerCase().endsWith('.json')) {
          throw new Error('只允许上传 .json 格式的 bundle');
        }
        if (fileValue.size > MAX_VIEWER_BUNDLE_SIZE) {
          throw new Error(
            `bundle 文件不能超过 ${MAX_VIEWER_BUNDLE_SIZE / 1024 / 1024}MB`
          );
        }

        const text = await fileValue.text();
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          throw new Error('bundle 不是合法的 JSON');
        }
        // parseBundle 会补齐默认字段，校验用独立副本以保留导出的原始字段
        const validated = parseBundle(JSON.parse(text));
        (raw as { avatar: { vrm: string } }).avatar.vrm = modelUrl;
        const buffer = Buffer.from(JSON.stringify(raw), 'utf8');

        let fileName = '';
        let key = '';
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const candidate = `bundle-${Date.now()}-${randomUUID().slice(0, 8)}.json`;
          const candidateKey = `uploads/model/${slug}/bundle/${candidate}`;
          if (!(await uploadFileExists(candidateKey))) {
            fileName = candidate;
            key = candidateKey;
            break;
          }
        }
        if (!key) throw new Error('生成资源文件名失败，请重试');

        await putUploadFile(key, buffer, 'application/json; charset=utf-8');
        const url = `/uploads/model/${slug}/bundle/${fileName}`;
        logger.info('上传 Animator Bundle 成功', {
          slug,
          fileName,
          version: validated.version,
          clips: Object.keys(validated.clips).length,
          params: Array.isArray(validated.params) ? validated.params.length : 0,
          userId: user.id,
        });
        return { success: true, data: { url, name: fileName } };
      } catch (error) {
        logger.error('上传 Animator Bundle 失败', error);
        return { success: false, error: getErrorMessage(error, '上传失败') };
      }
    },
    { rateLimitKey: 'viewer-models-upload' }
  );
}
