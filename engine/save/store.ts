import { SaveGame, SaveMeta } from './types';

/** Where saves live. One implementation per platform: IndexedDB in the browser, memory in tests. */
export interface SaveStore {
  list(): Promise<SaveMeta[]>;
  get(id: string): Promise<SaveGame | null>;
  /** Writes the snapshot and its meta together: both land or neither does. */
  put(save: SaveGame): Promise<void>;
  delete(id: string): Promise<void>;
}

export class MemorySaveStore implements SaveStore {
  private saves = new Map<string, string>();
  /** Test hook: make the next put fail, to check that nothing is lost. */
  failNextPut = false;

  async list() { return [...this.saves.values()].map(raw => (JSON.parse(raw) as SaveGame).meta).sort((a, b) => b.savedAt.localeCompare(a.savedAt)); }
  async get(id: string) { const raw = this.saves.get(id); return raw ? (JSON.parse(raw) as SaveGame) : null; }
  async put(save: SaveGame) {
    if (this.failNextPut) { this.failNextPut = false; throw new Error('disk full'); }
    this.saves.set(save.meta.id, JSON.stringify(save));
  }
  async delete(id: string) { this.saves.delete(id); }
}
