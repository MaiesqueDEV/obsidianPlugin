export type StoreNamespace = 'secrets' | 'sync_state' | 'op_queue' | 'conflicts';

export interface KeyValueStore {
  get<T>(namespace: StoreNamespace, key: string): Promise<T | undefined>;
  set<T>(namespace: StoreNamespace, key: string, value: T): Promise<void>;
  delete(namespace: StoreNamespace, key: string): Promise<void>;
  clear(namespace: StoreNamespace): Promise<void>;
  listKeys(namespace: StoreNamespace): Promise<string[]>;
  getAll<T>(namespace: StoreNamespace): Promise<Array<{ key: string; value: T }>>;
}

const DB_VERSION = 1;
const STORE_NAMES: StoreNamespace[] = ['secrets', 'sync_state', 'op_queue', 'conflicts'];

/**
 * Persistência local em IndexedDB isolada por cofre, fora da pasta de notas (`data.json`).
 * Suporta Structured Clone de `CryptoKey` não-exportável no Electron, Android WebView e iOS WKWebView.
 */
export class IndexedDbKeyValueStore implements KeyValueStore {
  private readonly dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(vaultStorageScope: string) {
    this.dbName = `vaultbridge:${vaultStorageScope}`;
  }

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB não disponível neste ambiente.'));
        return;
      }

      const req = indexedDB.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORE_NAMES) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name);
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Falha ao abrir IndexedDB.'));
    });

    return this.dbPromise;
  }

  async get<T>(namespace: StoreNamespace, key: string): Promise<T | undefined> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(namespace, 'readonly');
      const req = tx.objectStore(namespace).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  }

  async set<T>(namespace: StoreNamespace, key: string, value: T): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(namespace, 'readwrite');
      const req = tx.objectStore(namespace).put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async delete(namespace: StoreNamespace, key: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(namespace, 'readwrite');
      const req = tx.objectStore(namespace).delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async clear(namespace: StoreNamespace): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(namespace, 'readwrite');
      const req = tx.objectStore(namespace).clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async listKeys(namespace: StoreNamespace): Promise<string[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(namespace, 'readonly');
      const req = tx.objectStore(namespace).getAllKeys();
      req.onsuccess = () => resolve((req.result as IDBValidKey[]).map(String));
      req.onerror = () => reject(req.error);
    });
  }

  async getAll<T>(namespace: StoreNamespace): Promise<Array<{ key: string; value: T }>> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(namespace, 'readonly');
      const store = tx.objectStore(namespace);
      const result: Array<{ key: string; value: T }> = [];
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve(result);
          return;
        }
        result.push({ key: String(cursor.key), value: cursor.value as T });
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }
}

export class InMemoryKeyValueStore implements KeyValueStore {
  private readonly stores = new Map<StoreNamespace, Map<string, unknown>>([
    ['secrets', new Map()],
    ['sync_state', new Map()],
    ['op_queue', new Map()],
    ['conflicts', new Map()],
  ]);

  private getMap(namespace: StoreNamespace): Map<string, unknown> {
    let map = this.stores.get(namespace);
    if (!map) {
      map = new Map();
      this.stores.set(namespace, map);
    }
    return map;
  }

  async get<T>(namespace: StoreNamespace, key: string): Promise<T | undefined> {
    return this.getMap(namespace).get(key) as T | undefined;
  }

  async set<T>(namespace: StoreNamespace, key: string, value: T): Promise<void> {
    this.getMap(namespace).set(key, value);
  }

  async delete(namespace: StoreNamespace, key: string): Promise<void> {
    this.getMap(namespace).delete(key);
  }

  async clear(namespace: StoreNamespace): Promise<void> {
    this.getMap(namespace).clear();
  }

  async listKeys(namespace: StoreNamespace): Promise<string[]> {
    return Array.from(this.getMap(namespace).keys());
  }

  async getAll<T>(namespace: StoreNamespace): Promise<Array<{ key: string; value: T }>> {
    return Array.from(this.getMap(namespace).entries()).map(([key, value]) => ({
      key,
      value: value as T,
    }));
  }
}
