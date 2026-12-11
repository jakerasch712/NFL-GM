import { SaveStore } from './store';
import { FranchiseState, SAVE_SCHEMA_VERSION, SaveError, SaveGame, SaveKind, SaveMeta } from './types';
import { validateState } from './codec';
import { migrateState } from './migrations';

export const AUTOSAVE_ID = 'autosave';
export const AUTOSAVE_PREVIOUS_ID = 'autosave-previous';

export function summarize(state: FranchiseState): SaveMeta['summary'] {
  const team = state.selectedTeamId ? state.teams[state.selectedTeamId] : null;
  return {
    teamId: state.selectedTeamId, teamName: team ? `${team.city ?? ''} ${team.name ?? ''}`.trim() : 'No team',
    year: state.leagueState.year, week: state.leagueState.week, phase: String(state.leagueState.currentPhase), players: state.allPlayers.length
  };
}

export interface SaveService {
  list(): Promise<SaveMeta[]>;
  /** Rolling autosave. The previous autosave is kept, so one bad write never costs the franchise. */
  autosave(state: FranchiseState): Promise<SaveMeta>;
  /** Writes a named slot. Pass `id` to overwrite a slot, omit it to create one. */
  saveSlot(state: FranchiseState, name: string, id?: string): Promise<SaveMeta>;
  load(id: string): Promise<SaveGame>;
  /** Imports an already parsed save as a new manual slot. */
  importSave(save: SaveGame): Promise<SaveMeta>;
  remove(id: string): Promise<void>;
  /** Newest usable save of any kind, falling back to the previous autosave if the latest is unreadable. */
  latest(): Promise<SaveGame | null>;
}

/** The clock and id source are injected so tests are deterministic. */
export function createSaveService(store: SaveStore, now: () => Date = () => new Date(), newId: () => string = () => `slot-${globalThis.crypto.randomUUID()}`): SaveService {
  const build = (state: FranchiseState, id: string, name: string, kind: SaveKind, createdAt?: string): SaveGame => ({
    meta: { id, name, kind, schemaVersion: SAVE_SCHEMA_VERSION, createdAt: createdAt ?? now().toISOString(), savedAt: now().toISOString(), bytes: JSON.stringify(state).length, summary: summarize(state) },
    state
  });

  return {
    list: () => store.list(),

    async autosave(state) {
      validateState(state);
      const current = await store.get(AUTOSAVE_ID);
      // Keep the last good autosave before replacing it.
      if (current) await store.put({ ...current, meta: { ...current.meta, id: AUTOSAVE_PREVIOUS_ID, kind: 'auto_previous', name: 'Previous autosave' } });
      const save = build(state, AUTOSAVE_ID, 'Autosave', 'auto', current?.meta.createdAt);
      await store.put(save);
      return save.meta;
    },

    async saveSlot(state, name, id) {
      validateState(state);
      const existing = id ? await store.get(id) : null;
      const save = build(state, id ?? newId(), name.trim() || 'Untitled save', 'manual', existing?.meta.createdAt);
      await store.put(save);
      return save.meta;
    },

    async load(id) {
      const save = await store.get(id);
      if (!save) throw new SaveError('storage', 'That save no longer exists');
      // A save written by an older build is brought forward on the way out; the stored copy is left as it was.
      const state = migrateState(save.state, save.meta.schemaVersion);
      validateState(state);
      return { meta: { ...save.meta, schemaVersion: SAVE_SCHEMA_VERSION }, state };
    },

    async importSave(save) {
      const imported = build(save.state, newId(), save.meta.name || 'Imported save', 'manual', save.meta.createdAt);
      await store.put(imported);
      return imported.meta;
    },

    remove: id => store.delete(id),

    async latest() {
      const metas = (await store.list()).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
      for (const meta of metas) {
        try { return await this.load(meta.id); } catch { /* try the next one */ }
      }
      return null;
    }
  };
}
