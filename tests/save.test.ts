import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { MOCK_COACHES, MOCK_PLAYERS, MOCK_SCOUTS, TEAMS_DB, DRAFT_CLASS, INITIAL_PICKS } from '../constants';
import { INITIAL_HEAD_COACH_PROFILE } from '../data/hc09Data';
import { LeaguePhase } from '../types';
import { createSeason } from '../engine/season';
import {
  AUTOSAVE_ID, AUTOSAVE_PREVIOUS_ID, createSaveService, FranchiseState, IndexedDbSaveStore, MemorySaveStore, migrateState, parseSave, SaveError,
  serializeSave, SAVE_SCHEMA_VERSION, validateState
} from '../engine/save';

const teamId = Object.keys(TEAMS_DB)[0];
const franchise = (week = 1): FranchiseState => ({
  selectedTeamId: teamId, currentView: 'DASHBOARD', teams: TEAMS_DB, allPlayers: MOCK_PLAYERS, coaches: MOCK_COACHES, tradeHistory: [],
  prospects: DRAFT_CLASS, scouts: MOCK_SCOUTS, picks: INITIAL_PICKS, teamBudget: 255.4, coachProfile: INITIAL_HEAD_COACH_PROFILE,
  leagueState: { currentPhase: LeaguePhase.REGULAR_SEASON, week, year: 2027, salaryCap: 255.4, difficulty: 'Simulation' }, lastGameResult: null,
  season: createSeason(2027, Object.values(TEAMS_DB).map((t: any) => ({ id: t.id, division: t.division }))), seasonHistory: [],
  offseason: null, retired: []
});
let tick = 0;
const clock = () => new Date(Date.UTC(2027, 0, 1, 0, 0, tick++));
const service = (store = new MemorySaveStore()) => ({ store, svc: createSaveService(store, clock, () => `slot-${tick++}`) });

test('save: the real franchise state survives a JSON round trip exactly', () => {
  const state = franchise();
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
});

test('save: autosave keeps the previous autosave and load returns the exact state', async () => {
  const { svc, store } = service();
  await svc.autosave(franchise(1));
  await svc.autosave(franchise(2));
  assert.equal((await svc.load(AUTOSAVE_ID)).state.leagueState.week, 2);
  assert.equal((await svc.load(AUTOSAVE_PREVIOUS_ID)).state.leagueState.week, 1);
  assert.equal((await store.list()).length, 2);
});

test('save: a failed write leaves the last good autosave readable', async () => {
  const { svc, store } = service();
  await svc.autosave(franchise(3));
  store.failNextPut = true;
  await assert.rejects(() => svc.autosave(franchise(4)));
  assert.equal((await svc.latest())!.state.leagueState.week, 3);
});

test('save: slots overwrite in place and keep their creation time', async () => {
  const { svc } = service();
  const first = await svc.saveSlot(franchise(1), 'Before the trade');
  const again = await svc.saveSlot(franchise(5), 'Before the trade', first.id);
  assert.equal(again.id, first.id);
  assert.equal(again.createdAt, first.createdAt);
  assert.ok(again.savedAt > first.savedAt);
  assert.equal((await svc.list()).length, 1);
  assert.equal((await svc.load(first.id)).state.leagueState.week, 5);
});

test('save: export then import restores the same franchise', async () => {
  const { svc } = service();
  const meta = await svc.saveSlot(franchise(7), 'Export me');
  const text = serializeSave(await svc.load(meta.id));
  const parsed = parseSave(text);
  assert.deepEqual(parsed.state, franchise(7));
  const imported = await svc.importSave(parsed);
  assert.notEqual(imported.id, meta.id);
  assert.equal((await svc.load(imported.id)).state.leagueState.week, 7);
});

test('save: damaged, foreign and newer files are refused with a clear code', async () => {
  const { svc } = service();
  const meta = await svc.saveSlot(franchise(), 'x');
  const text = serializeSave(await svc.load(meta.id));
  const code = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as SaveError).code; } return 'none'; };
  assert.equal(code(() => parseSave('not json')), 'bad_format');
  assert.equal(code(() => parseSave('{"hello":1}')), 'bad_format');
  assert.equal(code(() => parseSave(text.replace('"teamBudget":255.4', '"teamBudget":999'))), 'corrupt');
  assert.equal(code(() => parseSave(text.replace(`"schemaVersion":${SAVE_SCHEMA_VERSION},"meta"`, `"schemaVersion":${SAVE_SCHEMA_VERSION + 1},"meta"`))), 'too_new');
  const broken = { ...franchise(), allPlayers: 'nope' };
  assert.throws(() => validateState(broken), SaveError);
  assert.throws(() => validateState({ ...franchise(), selectedTeamId: 'ZZZ' }), SaveError);
});

test('save: migrations run in order and a missing step is an error', () => {
  const steps = { 1: (s: any) => ({ ...s, a: 1 }), 2: (s: any) => ({ ...s, b: s.a + 1 }) };
  assert.deepEqual(migrateState({}, 1, steps, 3), { a: 1, b: 2 });
  assert.deepEqual(migrateState({ a: 1 }, 2, steps, 3), { a: 1, b: 2 });
  assert.throws(() => migrateState({}, 1, { 1: (s: any) => s }, 3), SaveError);
  assert.throws(() => migrateState({}, 4, steps, 3), SaveError);
});

test('save: IndexedDB store lists metas without snapshots, saves, loads and deletes', async () => {
  const store = new IndexedDbSaveStore(new IDBFactory());
  const svc = createSaveService(store, clock, () => `slot-${tick++}`);
  await svc.autosave(franchise(2));
  const meta = await svc.saveSlot(franchise(9), 'Week nine');
  const list = await svc.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].id, meta.id);
  assert.equal(list[0].summary.week, 9);
  assert.deepEqual((await svc.load(meta.id)).state, franchise(9));
  await svc.remove(meta.id);
  assert.equal((await svc.list()).length, 1);
  assert.equal((await svc.latest())!.state.leagueState.week, 2);
});

test('save: a version 1 franchise is migrated to the season model, from a file and from the stored autosave', async () => {
  const { season: _season, seasonHistory: _history, ...v1 } = franchise(3);
  const old = { ...v1, teams: Object.fromEntries(Object.entries(TEAMS_DB).map(([id, t]) => [id, { ...t, record: '2-1-0' }])) };
  const migrated = migrateState(old, 1);
  assert.equal(migrated.season.year, 2027);
  assert.equal(migrated.season.games.length, 272);
  assert.equal(migrated.leagueState.week, 3, 'the saved week is kept');
  assert.equal(migrated.teams[teamId].record, '0-0-0', 'records are rebuilt from results, not from the old text');
  assert.doesNotThrow(() => validateState(migrated));
  // A v1 save sitting in the browser's database is upgraded when it is loaded.
  const store = new MemorySaveStore();
  await store.put({ meta: { id: AUTOSAVE_ID, name: 'Autosave', kind: 'auto', schemaVersion: 1, createdAt: 'a', savedAt: 'b', bytes: 0, summary: { teamId, teamName: 'x', year: 2027, week: 3, phase: 'REGULAR_SEASON', players: 0 } }, state: old as any });
  const loaded = await createSaveService(store).load(AUTOSAVE_ID);
  assert.equal(loaded.state.season.games.length, 272);
  assert.equal(loaded.meta.schemaVersion, SAVE_SCHEMA_VERSION);
  // The stored copy is not rewritten by a load.
  assert.equal((await store.get(AUTOSAVE_ID))!.meta.schemaVersion, 1);
});

test('save: a version 1 save stuck in the old playoff phase restarts the regular season of its year', () => {
  const { season: _s, seasonHistory: _h, ...v1 } = franchise(1);
  const stuck = migrateState({ ...v1, leagueState: { ...v1.leagueState, currentPhase: LeaguePhase.PLAYOFFS, week: 1 } }, 1);
  assert.equal(stuck.leagueState.currentPhase, LeaguePhase.REGULAR_SEASON);
});

test('save: a version 2 franchise is migrated with no offseason and nobody retired', () => {
  const { offseason, retired, ...old } = franchise();
  const migrated = migrateState(old, 2);
  assert.equal(migrated.offseason, null);
  assert.deepEqual(migrated.retired, []);
  validateState(migrated);
});
