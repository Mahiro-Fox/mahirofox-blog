'use server';

import { revalidatePath } from 'next/cache';
import { MAX_FILE_SIZE } from '@/constant';
import { deleteR2Object, listR2Objects } from '@/lib/cloudflare/r2';
import type {
  ViewerModel,
  ViewerModelAdmin,
  ViewerModelInput,
  ViewerModelUpdate,
} from '@/lib/experience/viewer-model-types';
import { goFetch, withGoAuth } from '@/lib/integrations/go-api';
import { putUploadFile } from '@/lib/storage/uploads';
import {
  withActionPermission,
  type ActionResponse,
} from '@/utils/action-response';
import { createLogger } from '@/utils/logger';
import { getErrorMessage } from '@/utils/utils';

const logger = createLogger('ViewerModelActions');

const ADMIN_MODELS_API = '/api/admin/viewer-models';
/** 预设目录只允许位于 uploads/model 下，避免误操作整个桶 */
const PRESETS_ROOT = 'uploads/model/';

export interface ViewerPresetFile {
  name: string;
  key: string;
  size: number;
}

// === 公开读取 ===

/** 前台读取启用的模型列表；接口失败返回 null，由页面回退到常量兜底 */
export async function getPublicViewerModels(): Promise<ViewerModel[] | null> {
  try {
    return await goFetch<ViewerModel[]>('/api/viewer-models');
  } catch (error) {
    logger.error('获取预览器模型失败，使用本地兜底配置', error);
    return null;
  }
}

// === 管理端 CRUD ===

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

/** 预设文件变更后自增 resources 版本号，让前台 SWR 缓存失效 */
export async function adminBumpViewerAssetsVersion(
  slug: string
): Promise<ActionResponse<number>> {
  return withActionPermission(
    'models:update',
    async (user, ctx) => {
      try {
        const data = await goFetch<{ assetsVersion: number }>(
          `${ADMIN_MODELS_API}/${encodeURIComponent(slug)}/assets-version`,
          withGoAuth(ctx, { method: 'POST' })
        );
        logger.info('更新预览器资源版本', {
          slug,
          version: data.assetsVersion,
          userId: user.id,
        });
        revalidatePath('/', 'layout');
        return { success: true, data: data.assetsVersion };
      } catch (error) {
        logger.error('更新预览器资源版本失败', error, { slug });
        return {
          success: false,
          error: getErrorMessage(error, '更新资源版本失败'),
        };
      }
    },
    { rateLimitKey: 'viewer-models' }
  );
}

// === 上传与预设文件管理 ===

function assertSlug(value: FormDataEntryValue | null): string {
  const slug = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(slug)) {
    throw new Error('模型 slug 不合法');
  }
  return slug;
}

function assertFile(file: FormDataEntryValue | null, ext: string): File {
  if (!(file instanceof File)) throw new Error('没有提供文件');
  if (!file.name.toLowerCase().endsWith(ext)) {
    throw new Error(`只允许上传 ${ext} 文件`);
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`文件大小不能超过 ${MAX_FILE_SIZE / 1024 / 1024}MB`);
  }
  return file;
}

function sanitizeFileName(name: string): string {
  const sanitized = name
    .replace(/[^\w\u4e00-\u9fa5.-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+/, '');
  if (!sanitized) throw new Error('文件名不合法');
  return sanitized;
}

function stripExtension(name: string): string {
  return name.replace(/\.[^/.]+$/, '') || name;
}

/** 预设目录前缀校验：只允许 uploads/model/ 下、无穿越、以 / 结尾 */
function normalizePresetsPrefix(value: string): string {
  const dir = value.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (
    !dir.startsWith(PRESETS_ROOT) ||
    dir.includes('..') ||
    !dir.endsWith('/')
  ) {
    throw new Error('表情预设目录不合法');
  }
  return dir;
}

/** 上传 .vrma 动画到 model/<slug>/animation/，返回可直接写进 animations 的条目 */
export async function adminUploadViewerAnimation(
  formData: FormData
): Promise<ActionResponse<{ name: string; url: string }>> {
  return withActionPermission(
    'models:upload',
    async (user) => {
      try {
        const slug = assertSlug(formData.get('slug'));
        const file = assertFile(formData.get('file'), '.vrma');
        const fileName = sanitizeFileName(file.name);
        const dir = `model/${slug}/animation`;
        await putUploadFile(
          `uploads/${dir}/${fileName}`,
          Buffer.from(await file.arrayBuffer()),
          'model/gltf-binary'
        );
        logger.info('上传 VRMA 动画成功', {
          slug,
          fileName,
          userId: user.id,
        });
        return {
          success: true,
          data: { name: stripExtension(fileName), url: `/uploads/${dir}/${fileName}` },
        };
      } catch (error) {
        logger.error('上传 VRMA 动画失败', error);
        return { success: false, error: getErrorMessage(error, '上传失败') };
      }
    },
    { rateLimitKey: 'viewer-models-upload' }
  );
}

/** 列出预设目录下的 .anim 文件 */
export async function adminListViewerExpressionPresets(
  slug: string,
  prefix: string
): Promise<ActionResponse<ViewerPresetFile[]>> {
  return withActionPermission('models:read', async () => {
    try {
      // slug 仅用于日志定位，目录以 prefix 为准
      const dir = normalizePresetsPrefix(prefix);
      const files = (await listR2Objects(dir))
        .filter((object) => object.key.toLowerCase().endsWith('.anim'))
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((object) => ({
          name: object.key.slice(object.key.lastIndexOf('/') + 1),
          key: object.key,
          size: object.size,
        }));
      return { success: true, data: files };
    } catch (error) {
      logger.error('列出表情预设失败', error, { slug, prefix });
      return {
        success: false,
        error: getErrorMessage(error, '获取预设列表失败'),
      };
    }
  });
}

/** 上传 .anim 表情预设到指定目录 */
export async function adminUploadViewerExpressionPreset(
  formData: FormData
): Promise<ActionResponse<ViewerPresetFile>> {
  return withActionPermission(
    'models:upload',
    async (user) => {
      try {
        const dir = normalizePresetsPrefix(String(formData.get('prefix') ?? ''));
        const file = assertFile(formData.get('file'), '.anim');
        const fileName = sanitizeFileName(file.name);
        const buffer = Buffer.from(await file.arrayBuffer());
        await putUploadFile(
          `${dir}${fileName}`,
          buffer,
          'text/plain; charset=utf-8'
        );
        logger.info('上传表情预设成功', {
          dir,
          fileName,
          userId: user.id,
        });
        return {
          success: true,
          data: { name: fileName, key: `${dir}${fileName}`, size: buffer.length },
        };
      } catch (error) {
        logger.error('上传表情预设失败', error);
        return { success: false, error: getErrorMessage(error, '上传失败') };
      }
    },
    { rateLimitKey: 'viewer-models-upload' }
  );
}

/** 删除预设目录下的单个 .anim 文件 */
export async function adminDeleteViewerExpressionPreset(
  prefix: string,
  key: string
): Promise<ActionResponse<void>> {
  return withActionPermission(
    'models:upload',
    async (user) => {
      try {
        const dir = normalizePresetsPrefix(prefix);
        if (!key.startsWith(dir) || !key.toLowerCase().endsWith('.anim')) {
          return { success: false, error: '非法的文件路径' };
        }
        await deleteR2Object(key);
        logger.info('删除表情预设成功', { key, userId: user.id });
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('删除表情预设失败', error, { key });
        return { success: false, error: getErrorMessage(error, '删除失败') };
      }
    },
    { rateLimitKey: 'viewer-models-upload' }
  );
}
