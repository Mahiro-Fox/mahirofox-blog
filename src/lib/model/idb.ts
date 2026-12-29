/**
 * 调试台的本地缓存（IndexedDB）。
 *
 * 每个后台模型按 `ViewerModel.id` 独立存一份资源：
 * - `bundle.json` 原文 + VRM 二进制（Blob）放在同一条记录里，单事务原子覆盖；
 * - 参数快照单独一条键，写入时不会重写大资源，且带内容 sha1 防止串版本。
 *
 * 本地拖入的模型走独立的 local 命名空间，只按 bundle sha1 存参数快照，
 * 不触碰后台模型的资源或快照。旧版 latest / 按 sha1 副本 / 单槽快照在升级时清理。
 * 隐私模式 / 配额满 / 数据损坏时所有操作都静默降级，页面照常走网络。
 */

import { createIdbStore, removeKeys } from '@/lib/storage/idb';

const MODULE_PREFIX = 'mahiro:model:';
/** v1 遗留键：mahiro:model:bundle:latest、mahiro:model:bundle:<sha1>、mahiro:model:params */
const LEGACY_BUNDLE_PREFIX = 'mahiro:model:bundle:';
const LEGACY_PARAMS_KEY = 'mahiro:model:params';

const REMOTE_ASSET_PREFIX = 'mahiro:model:remote:';
const REMOTE_PARAMS_PREFIX = 'mahiro:model:remote-params:';
const LOCAL_PARAMS_PREFIX = 'mahiro:model:local-params:';

export interface CachedModelAssets {
  id: string;
  version: number;
  sha1: string;
  text: string;
  vrm: Blob | ArrayBuffer;
  savedAt: number;
}

export interface ParamSnapshot {
  sha1: string;
  values: Record<string, number>;
  savedAt: number;
}

/** 参数快照的归属：后台模型按 id，本地拖入按 bundle sha1 隔离 */
export type ParamSnapshotTarget =
  | { scope: 'remote'; id: string; sha1: string }
  | { scope: 'local'; sha1: string };

function isLegacyKey(key: string): boolean {
  return key === LEGACY_PARAMS_KEY || key.startsWith(LEGACY_BUNDLE_PREFIX);
}

function remoteAssetKey(id: string): string {
  return `${REMOTE_ASSET_PREFIX}${encodeURIComponent(id)}`;
}

function paramKey(target: ParamSnapshotTarget): string {
  if (target.scope === 'remote') {
    return `${REMOTE_PARAMS_PREFIX}${encodeURIComponent(target.id)}`;
  }
  return `${LOCAL_PARAMS_PREFIX}${target.sha1}`;
}

const cache = createIdbStore('mahiro-model', 2, (store, oldVersion) => {
  if (oldVersion === 1) removeKeys(store, isLegacyKey);
});

export const idbGet = cache.get;
export const idbSet = cache.set;

/** 内容 sha1（十六进制）；非安全上下文拿不到 subtle 时返回 null，跳过缓存 */
export async function sha1Hex(text: string): Promise<string | null> {
  try {
    const data = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-1', data);
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

function isBinaryVrm(value: unknown): value is Blob | ArrayBuffer {
  if (typeof Blob !== 'undefined' && value instanceof Blob) return true;
  return value instanceof ArrayBuffer;
}

/** 按模型 id + assetsVersion 读取完整资源；缺字段 / 版本不符 / 损坏都当未命中 */
export async function readCachedModel(
  id: string,
  version: number
): Promise<CachedModelAssets | null> {
  const entry = await idbGet<CachedModelAssets>(remoteAssetKey(id));
  if (!entry || typeof entry !== 'object') return null;
  if (entry.id !== id || entry.version !== version) return null;
  if (typeof entry.sha1 !== 'string' || !entry.sha1) return null;
  if (typeof entry.text !== 'string') return null;
  if (!isBinaryVrm(entry.vrm)) return null;
  return entry;
}

/** bundle.json + VRM 写进同一条记录：单次 put，事务原子覆盖旧版本 */
export async function writeCachedModel(
  entry: CachedModelAssets
): Promise<boolean> {
  return idbSet(remoteAssetKey(entry.id), entry);
}

export async function readParamSnapshot(
  target: ParamSnapshotTarget
): Promise<Record<string, number> | null> {
  const entry = await idbGet<ParamSnapshot>(paramKey(target));
  if (!entry || typeof entry !== 'object') return null;
  if (entry.sha1 !== target.sha1) return null;
  if (
    !entry.values ||
    typeof entry.values !== 'object' ||
    Array.isArray(entry.values)
  ) {
    return null;
  }
  return entry.values;
}

/** 只写独立的小快照键，不碰 bundle / VRM 大记录 */
export async function writeParamSnapshot(
  target: ParamSnapshotTarget,
  values: Record<string, number>
): Promise<void> {
  await idbSet(paramKey(target), {
    sha1: target.sha1,
    values,
    savedAt: Date.now(),
  } satisfies ParamSnapshot);
}

/** 清掉本模块的所有本地缓存（资产区「恢复默认」之外的手动用例） */
export async function clearAvatarLabCache(): Promise<void> {
  await cache.write((store) =>
    removeKeys(store, (key) => key.startsWith(MODULE_PREFIX))
  );
}
