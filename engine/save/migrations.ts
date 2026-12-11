import { SAVE_SCHEMA_VERSION, SaveError } from './types';

/**
 * Migrations, keyed by the version they upgrade FROM. `MIGRATIONS[1]` turns a version 1 state into version 2.
 * Each one must be pure and must not drop data it does not understand.
 */
export const MIGRATIONS: Record<number, (state: any) => any> = {};

/** Brings a state from `fromVersion` up to the current schema. A save from a newer build is refused so it is never damaged. */
export function migrateState(state: any, fromVersion: number, migrations: Record<number, (state: any) => any> = MIGRATIONS, target = SAVE_SCHEMA_VERSION): any {
  if (!Number.isInteger(fromVersion) || fromVersion < 1) throw new SaveError('bad_format', `Unknown save version ${fromVersion}`);
  if (fromVersion > target) throw new SaveError('too_new', `This save was made by a newer version of the game (schema ${fromVersion}, this build reads ${target}). Update the game to open it.`);
  let current = state;
  for (let version = fromVersion; version < target; version++) {
    const step = migrations[version];
    if (!step) throw new SaveError('bad_format', `No migration from save version ${version}`);
    current = step(current);
  }
  return current;
}
