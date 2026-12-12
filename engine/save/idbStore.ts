import { SaveStore } from './store';
import { SaveError, SaveGame, SaveMeta } from './types';

const DB_NAME = 'nfl-gm';
const DB_VERSION = 1;
const SAVES = 'saves';
const METAS = 'metas';

const wrap = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/**
 * IndexedDB save store. Snapshots live in `saves` and small meta rows in `metas`, so the slot list never loads
 * megabytes of players. Both are written in one transaction.
 */
export class IndexedDbSaveStore implements SaveStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(private factory: IDBFactory = indexedDB) {}

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const request = this.factory.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(SAVES)) db.createObjectStore(SAVES, { keyPath: 'meta.id' });
          if (!db.objectStoreNames.contains(METAS)) db.createObjectStore(METAS, { keyPath: 'id' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new SaveError('storage', `Could not open the save database: ${request.error?.message ?? 'unknown error'}`));
      });
    }
    return this.dbPromise;
  }

  async list(): Promise<SaveMeta[]> {
    const db = await this.open();
    const metas = await wrap<SaveMeta[]>(db.transaction(METAS).objectStore(METAS).getAll());
    return metas.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  async get(id: string): Promise<SaveGame | null> {
    const db = await this.open();
    return (await wrap<SaveGame | undefined>(db.transaction(SAVES).objectStore(SAVES).get(id))) ?? null;
  }

  async put(save: SaveGame): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([SAVES, METAS], 'readwrite');
      tx.objectStore(SAVES).put(save);
      tx.objectStore(METAS).put(save.meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(new SaveError('storage', `Save failed: ${tx.error?.message ?? 'storage error'}`));
      tx.onabort = () => reject(new SaveError('storage', `Save failed: ${tx.error?.message ?? 'storage full or blocked'}`));
    });
  }

  async delete(id: string): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([SAVES, METAS], 'readwrite');
      tx.objectStore(SAVES).delete(id);
      tx.objectStore(METAS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(new SaveError('storage', 'Delete failed'));
    });
  }
}
