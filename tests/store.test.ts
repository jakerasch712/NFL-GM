import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppView, LeaguePhase } from '../types';
import { TEAMS_DB } from '../constants';
import { Action, createInitialState, franchiseReducer, StoreState } from '../store/franchiseStore';
import { capSpace, OFFSEASON_TUNING as T, tradePicks, signFreeAgentNow, OffseasonError } from '../engine/offseason';
import { validateState } from '../engine/save';

const teamId = Object.keys(TEAMS_DB)[0];
const run = (state: StoreState, ...actions: Action[]) => actions.reduce(franchiseReducer, state);
const start = () => run(createInitialState(), { type: 'selectTeam', teamId });

/** Plays every game to the end of the season through the store. */
const playSeason = (state: StoreState) => {
  let s = state, guard = 0;
  while (s.franchise.season.status !== 'complete' && guard++ < 40) s = run(s, { type: 'advance', progression: null });
  return s;
};

/** A user with no opinions: lets deals lapse, auto drafts, trims until legal, then starts the next season. */
const autopilot = (state: StoreState): StoreState => {
  let s = run(state, { type: 'advance', progression: null }, { type: 'offseason', op: 'endResign' }, { type: 'offseason', op: 'startDraft' }, { type: 'offseason', op: 'simDraft', toEnd: true });
  let guard = 0;
  while (guard++ < 60) {
    const f = s.franchise, off = f.offseason!;
    const roster = f.allPlayers.filter(p => p.teamId === teamId);
    if (roster.length <= T.rosterMax && capSpace(roster, off.cap, off.deadCap[teamId] ?? 0) >= 0) break;
    s = run(s, { type: 'offseason', op: 'release', playerId: [...roster].sort((a, b) => a.overall - b.overall)[0].id });
  }
  return run(s, { type: 'finishOffseason' });
};

test('store: the initial state is a valid franchise and the reducer is pure', () => {
  const s = start();
  assert.equal(s.franchise.selectedTeamId, teamId);
  validateState(s.franchise);
  assert.deepEqual(franchiseReducer(s, { type: 'advance', progression: null }), franchiseReducer(s, { type: 'advance', progression: null }));
});

test('store: patch accepts a value or an updater and ignores a no op', () => {
  const s = start();
  const a = run(s, { type: 'patch', key: 'teamBudget', update: 100 });
  assert.equal(a.franchise.teamBudget, 100);
  const b = run(a, { type: 'patch', key: 'teamBudget', update: prev => prev + 5 });
  assert.equal(b.franchise.teamBudget, 105);
  assert.equal(run(b, { type: 'patch', key: 'teamBudget', update: 105 }), b);
});

test('store: advance plays the season, then opens the offseason, then the next season starts', () => {
  let s = playSeason(start());
  assert.equal(s.franchise.season.status, 'complete');
  assert.equal(s.franchise.offseason, null);
  s = run(s, { type: 'advance', progression: null });
  assert.ok(s.franchise.offseason);
  assert.equal(s.franchise.currentView, AppView.OFFSEASON);
  assert.equal(s.franchise.leagueState.currentPhase, LeaguePhase.OFFSEASON_FA);
  // Advance during the offseason does not skip it.
  assert.equal(run(s, { type: 'advance', progression: null }).franchise.offseason, s.franchise.offseason);
  s = run(s, { type: 'offseason', op: 'endResign' }, { type: 'offseason', op: 'startDraft' });
  assert.equal(s.franchise.leagueState.currentPhase, LeaguePhase.OFFSEASON_DRAFT);
  s = run(s, { type: 'offseason', op: 'simDraft', toEnd: true });
  assert.equal(s.franchise.offseason!.stage, 'ready');
});

test('store: a refused action keeps the franchise and reports the reason', () => {
  const s = playSeason(start());
  const refused = run(s, { type: 'offseason', op: 'endResign' });
  assert.equal(refused.franchise, s.franchise);
  assert.match(refused.actionError!, /no offseason/i);
  const open = run(s, { type: 'advance', progression: null });
  const tooEarly = run(open, { type: 'offseason', op: 'startDraft' });
  assert.equal(tooEarly.franchise, open.franchise);
  assert.ok(tooEarly.actionError);
  assert.equal(run(tooEarly, { type: 'clearError' }).actionError, null);
  // Finishing too early is refused as well.
  assert.ok(run(open, { type: 'finishOffseason' }).actionError);
});

test('store: three full years run through the reducer, saves stay valid, records follow the season', () => {
  let s = start();
  for (let year = 0; year < 3; year++) {
    s = autopilot(playSeason(s));
    const f = s.franchise;
    validateState(f);
    assert.equal(f.offseason, null);
    assert.equal(f.season.year, 2028 + year);
    assert.equal(f.leagueState.year, 2028 + year);
    assert.equal(f.leagueState.week, 1);
    assert.ok(Object.values(f.teams).every((t: any) => t.record === '0-0-0'));
    assert.equal(f.seasonHistory.length, year + 1);
    assert.ok(f.retired.length > 0);
    assert.equal(JSON.stringify(JSON.parse(JSON.stringify(f))), JSON.stringify(f), 'JSON safe');
  }
});

test('store: in season signing uses the engine rules', () => {
  const s = start();
  const fa = { ...s.franchise.allPlayers.find(p => p.teamId === teamId)!, id: 'fa-x', teamId: 'FA' };
  const withFa = run(s, { type: 'patch', key: 'allPlayers', update: prev => [...prev, fa] });
  const ok = run(withFa, { type: 'signFreeAgent', playerId: 'fa-x' });
  if (!ok.actionError) assert.equal(ok.franchise.allPlayers.find(p => p.id === 'fa-x')!.teamId, teamId);
  assert.ok(run(withFa, { type: 'signFreeAgent', playerId: 'nobody' }).actionError);
  assert.throws(() => signFreeAgentNow(withFa.franchise.allPlayers, teamId, 255.4, 2027, 'nobody'), OffseasonError);
});

test('picks: trades follow the value chart and cannot move used or foreign picks', () => {
  const mk = (id: string, owner: string, value: number) => ({ id, round: 1, pickNumber: 1, originalTeamId: owner, currentTeamId: owner, year: 2028, value });
  const picks = [mk('a', 'ME', 1000), mk('b', 'CPU', 500), mk('c', 'CPU', 950), mk('d', 'ME', 400)];
  const swapped = tradePicks(picks, 'ME', 'CPU', ['a'], ['b']);
  assert.equal(swapped.find(p => p.id === 'a')!.currentTeamId, 'CPU');
  assert.equal(swapped.find(p => p.id === 'b')!.currentTeamId, 'ME');
  assert.throws(() => tradePicks(picks, 'ME', 'CPU', ['d'], ['b']), /want more/);
  assert.throws(() => tradePicks(picks, 'ME', 'CPU', ['a'], ['d']), OffseasonError);
  assert.throws(() => tradePicks(picks, 'ME', 'CPU', ['a'], ['b'], new Set(['b'])), /already used/);
  assert.throws(() => tradePicks(picks, 'ME', 'ME', ['a'], []), OffseasonError);
});
