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

const DB_NAME = 'mahiro-model';
const DB_VERSION = 2;
const STORE = 'kv';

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

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    let settled = false;
    request.onerror = () => {
      if (settled) return;
      settled = true;
      reject(request.error ?? new Error('open failed'));
    };
    // 其他连接占用导致升级阻塞：及时降级，等调用方不再等待后又打开时关闭连接
    request.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error('open blocked'));
    };
    request.onupgradeneeded = (event) => {
      const db = request.result;
      const tx = request.transaction;
      let store: IDBObjectStore;
      if (!db.objectStoreNames.contains(STORE)) {
        store = db.createObjectStore(STORE);
      } else if (tx) {
        store = tx.objectStore(STORE);
      } else {
        return;
      }
      // 只清理本模块 v1 遗留键：latest、重复 sha1 副本、单槽参数快照
      if (tx && event.oldVersion > 0 && event.oldVersion < 2) {
        const cursorRequest = store.openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;
          if (typeof cursor.key === 'string' && isLegacyKey(cursor.key)) {
            cursor.delete();
          }
          cursor.continue();
        };
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      resolve(db);
    };
  });
}

export async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openDb();
    try {
      return await new Promise<T | null>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const request = tx.objectStore(STORE).get(key);
        request.onsuccess = () => resolve((request.result as T) ?? null);
        request.onerror = () => reject(request.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function idbSet(key: string, value: unknown): Promise<boolean> {
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      return true;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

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
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const request = store.openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          if (
            typeof cursor.key === 'string' &&
            cursor.key.startsWith(MODULE_PREFIX)
          ) {
            cursor.delete();
          }
          cursor.continue();
        };
        request.onerror = () => reject(request.error);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    // 清缓存失败不影响使用
  }
}
