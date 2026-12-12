import { FranchiseState, SAVE_FORMAT, SAVE_SCHEMA_VERSION, SaveError, SaveGame, SaveMeta } from './types';
import { migrateState } from './migrations';

/** FNV-1a, 32 bit. Detects a truncated or edited file; it is not a security signature. */
export function checksum(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Checks the shape the game relies on. Cheap on purpose: the goal is to refuse files that would crash the app. */
export function validateState(state: any): asserts state is FranchiseState {
  const fail = (what: string) => { throw new SaveError('invalid_state', `Save is missing or has a bad "${what}"`); };
  if (!state || typeof state !== 'object') fail('state');
  for (const key of ['allPlayers', 'coaches', 'tradeHistory', 'prospects', 'scouts', 'picks']) if (!Array.isArray(state[key])) fail(key);
  if (!state.teams || typeof state.teams !== 'object' || Array.isArray(state.teams)) fail('teams');
  if (!state.leagueState || typeof state.leagueState.week !== 'number' || typeof state.leagueState.year !== 'number') fail('leagueState');
  if (!state.coachProfile || typeof state.coachProfile !== 'object') fail('coachProfile');
  if (typeof state.teamBudget !== 'number') fail('teamBudget');
  if (!state.season || !Array.isArray(state.season.games) || typeof state.season.year !== 'number' || !state.season.status) fail('season');
  if (!Array.isArray(state.seasonHistory)) fail('seasonHistory');
  if (!Array.isArray(state.retired)) fail('retired');
  if (state.offseason !== null && (typeof state.offseason !== 'object' || !state.offseason.stage)) fail('offseason');
  if (state.selectedTeamId !== null && typeof state.selectedTeamId !== 'string') fail('selectedTeamId');
  if (state.selectedTeamId !== null && !state.teams[state.selectedTeamId]) fail('selectedTeamId (team not in league)');
  if (!state.allPlayers.every((p: any) => p && typeof p.id === 'string' && typeof p.teamId === 'string')) fail('allPlayers (player without id or team)');
}

/** Export file: one JSON document with the meta, the state and a checksum of the state. */
export function serializeSave(save: SaveGame): string {
  const state = JSON.stringify(save.state);
  const meta: SaveMeta = { ...save.meta, bytes: state.length };
  return JSON.stringify({ format: SAVE_FORMAT, schemaVersion: SAVE_SCHEMA_VERSION, meta, checksum: checksum(state), state: JSON.parse(state) });
}

/** Reads an export file. Throws SaveError with a code the screen can explain. Migrates old saves forward. */
export function parseSave(text: string): SaveGame {
  let doc: any;
  try { doc = JSON.parse(text); } catch { throw new SaveError('bad_format', 'This file is not valid JSON'); }
  if (!doc || doc.format !== SAVE_FORMAT || !doc.meta || !doc.state) throw new SaveError('bad_format', 'This is not a save file from this game');
  if (typeof doc.checksum !== 'string' || checksum(JSON.stringify(doc.state)) !== doc.checksum) throw new SaveError('corrupt', 'The save file is damaged (checksum mismatch)');
  const state = migrateState(doc.state, doc.schemaVersion);
  validateState(state);
  return { meta: { ...doc.meta, schemaVersion: SAVE_SCHEMA_VERSION }, state };
}
