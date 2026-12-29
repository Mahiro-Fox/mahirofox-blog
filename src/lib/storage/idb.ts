// 每个功能独立建库，升级逻辑由调用方提供。缓存不可用时返回未命中。
const STORE = 'kv';

export function removeKeys(
  store: IDBObjectStore,
  matches: (key: string) => boolean
) {
  const request = store.openKeyCursor();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    if (typeof cursor.key === 'string' && matches(cursor.key)) {
      store.delete(cursor.primaryKey);
    }
    cursor.continue();
  };
}

export function createIdbStore(
  name: string,
  version: number,
  upgrade?: (store: IDBObjectStore, oldVersion: number) => void
) {
  function open() {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, version);
      let blocked = false;
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(new Error('IndexedDB 升级被阻塞'));
      };
      request.onupgradeneeded = (event) => {
        const db = request.result;
        const store = db.objectStoreNames.contains(STORE)
          ? request.transaction!.objectStore(STORE)
          : db.createObjectStore(STORE);
        upgrade?.(store, event.oldVersion);
      };
      request.onsuccess = () => {
        if (blocked) request.result.close();
        else resolve(request.result);
      };
    });
  }

  async function transaction<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => () => T,
    fallback: T
  ): Promise<T> {
    let db: IDBDatabase | undefined;
    try {
      db = await open();
      const tx = db.transaction(STORE, mode);
      const result = run(tx.objectStore(STORE));
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.onerror = () => reject(tx.error);
      });
      return result();
    } catch {
      return fallback;
    } finally {
      db?.close();
    }
  }

  function get<T>(key: string) {
    return transaction<T | null>(
      'readonly',
      (store) => {
        const request = store.get(key);
        return () => (request.result as T) ?? null;
      },
      null
    );
  }

  function write(change: (store: IDBObjectStore) => void) {
    return transaction(
      'readwrite',
      (store) => {
        change(store);
        return () => true;
      },
      false
    );
  }

  return {
    get,
    set: (key: string, value: unknown) =>
      write((store) => store.put(value, key)),
    write,
  };
}
