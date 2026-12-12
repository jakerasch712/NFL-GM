import { createSeason } from '../season';
import { LeaguePhase } from '../../types';
import { SAVE_SCHEMA_VERSION, SaveError } from './types';

/**
 * Migrations, keyed by the version they upgrade FROM. `MIGRATIONS[1]` turns a version 1 state into version 2.
 * Each one must be pure and must not drop data it does not understand.
 */
export const MIGRATIONS: Record<number, (state: any) => any> = {
  /**
   * 1 to 2: the season model. Version 1 had no schedule beyond four hand written weeks and kept records as text
   * on each team, changed by hand after a coached game. A fresh schedule is built for the saved year; the first
   * Advance Week simulates every game up to the saved week (catch up), so records are rebuilt from real results.
   * Records start from 0-0-0 for that reason. A save that was stuck in a version 1 playoff phase restarts the
   * regular season of its year, because version 1 never played a playoff.
   */
  1: (state: any) => {
    const teamList = Object.values(state.teams ?? {}).map((t: any) => ({ id: t.id as string, division: t.division as string }));
    const teams = Object.fromEntries(Object.entries(state.teams ?? {}).map(([id, t]: [string, any]) => [id, { ...t, record: '0-0-0' }]));
    const stuck = state.leagueState.currentPhase !== LeaguePhase.REGULAR_SEASON;
    return {
      ...state,
      teams,
      leagueState: stuck ? { ...state.leagueState, currentPhase: LeaguePhase.REGULAR_SEASON, week: 1 } : state.leagueState,
      season: createSeason(state.leagueState.year, teamList),
      seasonHistory: []
    };
  },
  /** 2 to 3: the offseason. No offseason in progress and nobody has retired yet. */
  2: (state: any) => ({ ...state, offseason: null, retired: [] })
};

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
