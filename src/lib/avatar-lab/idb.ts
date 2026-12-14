/**
 * 调试台的本地缓存（IndexedDB）。
 *
 * 只缓存两类东西（docs §8）：
 * - `bundle.json` 原文：按内容 sha1 存，`latest` 指针指向最近一次成功解析的那份；
 * - 最近一次的参数快照：换 bundle（sha1 变化）时自动失效。
 *
 * 68 MB 的 VRM 不写 IndexedDB（配额波动大），交给浏览器 HTTP 缓存。
 * 隐私模式 / 配额满时所有操作都静默降级，页面照常走网络。
 */

const DB_NAME = 'mahiro-avatar-lab';
const DB_VERSION = 1;
const STORE = 'kv';

const BUNDLE_PREFIX = 'mahiro:avatar-lab:bundle:';
const BUNDLE_LATEST = `${BUNDLE_PREFIX}latest`;
const PARAMS_KEY = 'mahiro:avatar-lab:params';

export interface CachedBundle {
  sha1: string;
  text: string;
  savedAt: number;
  /** 来源 URL；缓存只有一格，切到别的模型时靠它挡住上一份 */
  url: string;
}

export interface ParamSnapshot {
  sha1: string;
  values: Record<string, number>;
  savedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => reject(request.error ?? new Error('open failed'));
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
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

export async function idbDelete(key: string): Promise<void> {
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(key);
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

export async function readCachedBundle(
  url: string
): Promise<CachedBundle | null> {
  const entry = await idbGet<CachedBundle>(BUNDLE_LATEST);
  if (!entry || typeof entry.text !== 'string' || !entry.sha1) return null;
  // 缓存是「最近一份」：不是当前入口的就当没有，别把上一个模型顶上来
  if (entry.url !== url) return null;
  return entry;
}

/** 写 latest + 按 sha1 的副本；旧 sha1 的副本顺手删掉，避免越积越多 */
export async function writeCachedBundle(entry: CachedBundle): Promise<void> {
  const previous = await idbGet<CachedBundle>(BUNDLE_LATEST);
  await idbSet(BUNDLE_LATEST, entry);
  await idbSet(`${BUNDLE_PREFIX}${entry.sha1}`, entry);
  if (previous?.sha1 && previous.sha1 !== entry.sha1) {
    await idbDelete(`${BUNDLE_PREFIX}${previous.sha1}`);
  }
}

export async function readParamSnapshot(
  sha1: string
): Promise<Record<string, number> | null> {
  const entry = await idbGet<ParamSnapshot>(PARAMS_KEY);
  if (!entry || entry.sha1 !== sha1 || !entry.values) return null;
  return entry.values;
}

export async function writeParamSnapshot(
  sha1: string,
  values: Record<string, number>
): Promise<void> {
  await idbSet(PARAMS_KEY, {
    sha1,
    values,
    savedAt: Date.now(),
  } satisfies ParamSnapshot);
}

/** 清掉本地缓存（资产区「恢复默认」之外的手动用例） */
export async function clearAvatarLabCache(): Promise<void> {
  await idbDelete(BUNDLE_LATEST);
  await idbDelete(PARAMS_KEY);
}
