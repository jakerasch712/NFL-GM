import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AUTOSAVE_ID, createSaveService, FranchiseState, IndexedDbSaveStore, SaveError, SaveGame, SaveMeta, SaveService } from '../engine/save';

export type SaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

const AUTOSAVE_DELAY_MS = 2000;

let sharedService: SaveService | null = null;
/** One service per page. Falls back to null where IndexedDB does not exist (private mode on some browsers). */
function getService(): SaveService | null {
  if (sharedService) return sharedService;
  if (typeof indexedDB === 'undefined') return null;
  sharedService = createSaveService(new IndexedDbSaveStore());
  return sharedService;
}

/**
 * Autosaves the franchise two seconds after the last change and when the tab is hidden or closed, and exposes the
 * slot operations. `enabled` stays false until a team is chosen so an empty league never overwrites a real save.
 */
export function useFranchiseSave(state: FranchiseState, enabled: boolean) {
  const service = useMemo(getService, []);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slots, setSlots] = useState<SaveMeta[]>([]);
  const latest = useRef(state);
  latest.current = state;
  const dirty = useRef(false);
  const writing = useRef<Promise<unknown>>(Promise.resolve());

  const refresh = useCallback(async () => { if (service) setSlots(await service.list().catch(() => [])); }, [service]);

  const flush = useCallback(() => {
    if (!service || !dirty.current) return writing.current;
    dirty.current = false;
    setStatus('saving');
    // Writes run one after another so a slow write is never overtaken by a newer one.
    writing.current = writing.current.then(() => service.autosave(latest.current)).then(meta => {
      setLastSavedAt(meta.savedAt); setError(null); setStatus('saved');
    }).catch(err => {
      dirty.current = true; // keep the change pending so the next attempt retries it
      setError(err instanceof SaveError ? err.message : `Autosave failed: ${(err as Error).message}`); setStatus('error');
    });
    return writing.current;
  }, [service]);

  useEffect(() => {
    if (!enabled || !service) return;
    dirty.current = true;
    setStatus('pending');
    const timer = setTimeout(flush, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [state, enabled, service, flush]);

  useEffect(() => {
    if (!enabled) return;
    const onHide = () => { if (document.visibilityState === 'hidden') void flush(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', () => void flush());
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [enabled, flush]);

  useEffect(() => { void refresh(); }, [refresh, status]);

  return {
    available: service !== null, status, lastSavedAt, error, slots, refresh,
    /** Saves immediately (after a week advance or a trade) instead of waiting for the delay. */
    saveNow: flush,
    saveSlot: async (name: string, id?: string) => { if (!service) throw new SaveError('storage', 'This browser cannot store saves'); const meta = await service.saveSlot(latest.current, name, id); await refresh(); return meta; },
    load: async (id: string): Promise<SaveGame> => { if (!service) throw new SaveError('storage', 'This browser cannot store saves'); return service.load(id); },
    /** Before a new franchise starts, turns the current autosave into a named slot so it is not replaced. No-op when there is none. */
    archiveAutosave: async () => {
      if (!service) return;
      const current = await service.load(AUTOSAVE_ID).catch(() => null);
      if (current) { await service.saveSlot(current.state, `Before new game (${current.meta.summary.teamName}, ${current.meta.summary.year} wk ${current.meta.summary.week})`); await refresh(); }
    },
    latestSave: async (): Promise<SaveGame | null> => (service ? service.latest().catch(() => null) : null),
    importSave: async (save: SaveGame) => { if (!service) throw new SaveError('storage', 'This browser cannot store saves'); const meta = await service.importSave(save); await refresh(); return meta; },
    remove: async (id: string) => { if (service) { await service.remove(id); await refresh(); } }
  };
}
