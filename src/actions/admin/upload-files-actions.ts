'use server';

import path from 'path';
import { UPLOADS_DIR } from '@/constant';
import { pathCacheStore } from '@/store/path-cache-store';
import { uploadAssetFile } from '@/lib/storage/upload-file';
import {
  createUploadDirectory,
  deleteUploadDirectory,
  deleteUploadFile,
  isUploadDirectory,
  listUploadEntryPage,
  renameUploadEntry,
  resolveUploadKey,
  uploadFileExists,
} from '@/lib/storage/uploads';
import {
  withActionPermission,
  type ActionResponse,
} from '@/utils/action-response';
import { createLogger } from '@/utils/logger';
import { getErrorMessage } from '@/utils/utils';

const logger = createLogger('UploadFilesActions');

export interface FileItem {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number;
  lastUpdated: string;
  extension?: string;
}

export interface FileListResponse {
  items: FileItem[];
  currentPath: string;
  breadcrumb: string[];
  /** 下一页游标，undefined 表示已到末页（R2 原生游标） */
  nextCursor?: string;
}

/** 文件列表分页参数 */
export interface FileListPageOptions {
  cursor?: string;
  pageSize?: number;
  /** 当前目录下的名称前缀，对应 R2 ListObjectsV2 的 Prefix 过滤 */
  namePrefix?: string;
}

/** 搜索关键词只允许作为文件名前缀：去掉路径分隔符，限制长度 */
function normalizeNamePrefix(input?: string): string {
  if (!input) return '';
  return input.trim().replace(/[\\/]/g, '').slice(0, 128);
}

/** 去掉首尾斜杠并阻止路径穿越 */
function normalizeRelativePath(input?: string): string {
  const trimmed = (input ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!trimmed) return '';
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error('非法的路径');
  }
  return segments.join('/');
}

function assertValidName(name: string, label: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error(`${label}不能为空`);
  if (
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed === '.' ||
    trimmed === '..'
  ) {
    throw new Error(`${label}包含非法字符`);
  }
  return trimmed;
}

/** 相对路径 → 本地绝对目录（uploads 存储层用绝对目录映射 R2 前缀） */
function toAbsoluteDir(relativePath: string): string {
  return relativePath
    ? path.join(UPLOADS_DIR, ...relativePath.split('/'))
    : UPLOADS_DIR;
}

function toLogicalPath(relativePath: string, name: string): string {
  return `/uploads/${relativePath ? `${relativePath}/` : ''}${name}`;
}

// POST - 上传文件
export async function adminUploadFiles(formData: FormData): Promise<
  ActionResponse<{
    message: string;
    results: {
      name: string;
      path: string;
      success: boolean;
      converted?: boolean;
      error?: string;
    }[];
  }>
> {
  return withActionPermission('files:upload', async (user) => {
    try {
      const pathValue = formData.get('path') as string | null;
      const relativePath = normalizeRelativePath(pathValue ?? '');

      const files = formData.getAll('files') as File[];
      if (files.length === 0) {
        return { success: false, error: '没有提供文件' };
      }

      const results: {
        name: string;
        path: string;
        success: boolean;
        converted?: boolean;
        error?: string;
      }[] = [];

      for (const file of files) {
        try {
          const isImage =
            file.type.startsWith('image/') ||
            /\.(webp|png|jpe?g|gif)$/i.test(file.name);
          const data = await uploadAssetFile(file, {
            dir: relativePath,
            target: isImage ? 'image' : 'raw',
          });
          results.push({
            name: file.name,
            path: data.url,
            success: true,
            converted: data.converted,
          });
        } catch (error) {
          results.push({
            name: file.name,
            path: '',
            success: false,
            error: error instanceof Error ? error.message : '上传失败',
          });
        }
      }

      const successCount = results.filter((r) => r.success).length;
      const failCount = results.length - successCount;

      logger.info('上传文件完成', {
        count: files.length,
        relativePath,
        userId: user.id,
      });
      return {
        success: true,
        data: {
          message: `上传完成: ${successCount} 成功, ${failCount} 失败`,
          results,
        },
      };
    } catch (error) {
      logger.error('上传文件失败', error);
      return { success: false, error: getErrorMessage(error, '上传失败') };
    }
  });
}

// GET - 获取文件列表（游标分页，单次只拉一页）
export async function adminGetUploadFiles(
  relativePath?: string,
  options: FileListPageOptions = {}
): Promise<ActionResponse<FileListResponse>> {
  return withActionPermission('files:read', async (user) => {
    let finalRelativePath = relativePath;

    if (finalRelativePath === undefined && user.id) {
      const cachedPath = pathCacheStore.get(user.id);
      finalRelativePath = cachedPath !== null ? cachedPath : '';
    } else if (finalRelativePath === undefined) {
      finalRelativePath = '';
    }

    try {
      const normalizedPath = normalizeRelativePath(finalRelativePath);
      const page = await listUploadEntryPage(toAbsoluteDir(normalizedPath), {
        cursor: options.cursor,
        pageSize: options.pageSize,
        namePrefix: normalizeNamePrefix(options.namePrefix),
      });

      const items: FileItem[] = page.entries.map((entry) => ({
        name: entry.name,
        path: toLogicalPath(normalizedPath, entry.name),
        type: entry.type,
        size: entry.size,
        lastUpdated: entry.lastModified.toISOString(),
        extension: entry.type === 'file' ? entry.extension : undefined,
      }));

      return {
        success: true,
        data: {
          items,
          currentPath: normalizedPath,
          breadcrumb: normalizedPath ? normalizedPath.split('/') : [],
          nextCursor: page.nextCursor,
        },
      };
    } catch (error) {
      logger.error('获取文件列表失败', error, { relativePath });
      return {
        success: false,
        error: getErrorMessage(error, '获取文件列表失败'),
      };
    }
  });
}

// 创建文件夹
export async function createFolder(
  relativePath: string,
  folderName: string
): Promise<ActionResponse<{ folderName: string; message: string }>> {
  return withActionPermission('files:manageFolder', async (user) => {
    try {
      const dir = normalizeRelativePath(relativePath);
      const name = assertValidName(folderName, '文件夹名称');
      const key = resolveUploadKey(`uploads/${dir ? `${dir}/` : ''}${name}`);

      if ((await uploadFileExists(key)) || (await isUploadDirectory(key))) {
        return { success: false, error: `文件夹 ${name} 已存在` };
      }

      await createUploadDirectory(key);
      logger.info('创建文件夹成功', {
        relativePath: dir,
        folderName: name,
        userId: user.id,
      });
      return {
        success: true,
        data: { folderName: name, message: '创建成功' },
      };
    } catch (error) {
      logger.error('创建文件夹失败', error, { relativePath, folderName });
      return {
        success: false,
        error: getErrorMessage(error, '创建文件夹失败'),
      };
    }
  });
}

// 删除文件 / 文件夹
export async function deleteFile(
  filePath: string
): Promise<ActionResponse<{ message: string }>> {
  return withActionPermission('files:delete', async (user) => {
    try {
      const key = resolveUploadKey(filePath);
      if (await isUploadDirectory(key)) {
        await deleteUploadDirectory(key);
      } else if (await uploadFileExists(key)) {
        await deleteUploadFile(key);
      } else {
        return { success: false, error: '文件不存在' };
      }

      logger.info('删除文件成功', { filePath, userId: user.id });
      return { success: true, data: { message: '删除成功' } };
    } catch (error) {
      logger.error('删除失败', error, { filePath });
      return {
        success: false,
        error: getErrorMessage(error, '删除失败'),
      };
    }
  });
}

// 批量删除文件 / 文件夹（单条失败不影响其余项）
export async function deleteFiles(filePaths: string[]): Promise<
  ActionResponse<{
    deleted: string[];
    failed: { path: string; error: string }[];
  }>
> {
  return withActionPermission('files:delete', async (user) => {
    const deleted: string[] = [];
    const failed: { path: string; error: string }[] = [];

    for (const filePath of filePaths) {
      try {
        const key = resolveUploadKey(filePath);
        if (await isUploadDirectory(key)) {
          await deleteUploadDirectory(key);
        } else if (await uploadFileExists(key)) {
          await deleteUploadFile(key);
        } else {
          throw new Error('文件不存在');
        }
        deleted.push(filePath);
      } catch (error) {
        failed.push({
          path: filePath,
          error: error instanceof Error ? error.message : '删除失败',
        });
      }
    }

    logger.info('批量删除完成', {
      total: filePaths.length,
      deleted: deleted.length,
      failed: failed.length,
      userId: user.id,
    });

    return { success: true, data: { deleted, failed } };
  });
}

// 重命名文件 / 文件夹
export async function renameFile(
  oldPath: string,
  newName: string
): Promise<ActionResponse<{ message: string; newName: string }>> {
  return withActionPermission('files:update', async (user) => {
    try {
      const name = assertValidName(newName, '新名称');
      const key = resolveUploadKey(oldPath);

      const isDirectory = await isUploadDirectory(key);
      if (!isDirectory && !(await uploadFileExists(key))) {
        return { success: false, error: '文件不存在' };
      }

      const parent = key.slice(0, key.lastIndexOf('/'));
      const targetKey = `${parent}/${name}`;
      if (
        (await uploadFileExists(targetKey)) ||
        (await isUploadDirectory(targetKey))
      ) {
        return { success: false, error: `文件 ${name} 已存在` };
      }

      await renameUploadEntry(key, name);
      logger.info('重命名文件成功', {
        oldPath,
        newName: name,
        userId: user.id,
      });
      return { success: true, data: { message: '重命名成功', newName: name } };
    } catch (error) {
      logger.error('重命名失败', error, { oldPath, newName });
      return {
        success: false,
        error: getErrorMessage(error, '重命名失败'),
      };
    }
  });
}

// 缓存用户当前路径（Next.js 内存缓存，不涉及文件操作）
export async function cacheUploadPath(
  pathValue: string
): Promise<ActionResponse<void>> {
  return withActionPermission('files:read', async (user) => {
    try {
      if (user.id) {
        pathCacheStore.update(user.id, pathValue);
      }
      return { success: true, data: undefined };
    } catch (error) {
      logger.error('缓存路径失败', error, { path: pathValue });
      return { success: false, error: getErrorMessage(error, '缓存路径失败') };
    }
  });
}
