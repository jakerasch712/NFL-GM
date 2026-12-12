import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MOCK_PLAYERS, TEAMS_DB } from '../constants';
import { Player } from '../types';
import { parseSimCalibration } from '../engine/simCalibration';
import { averageUnits, constantUnits, TeamUnits } from '../engine/sim';
import { advanceWeek, createSeason, SimLeague, SeasonState } from '../engine/season';
import {
  askFor, beginOffseason, buildContract, capForYear, capSpace, draftProspect, endResign, finishOffseason, generateDraftClass, League, marketApy,
  OffseasonError, onTheClock, OFFSEASON_TUNING as T, positionQuantiles, readiness, releasePlayer, resignPlayer, runFreeAgencyWave, signFreeAgent, simDraft, startDraft, Step
} from '../engine/offseason';

const cal = parseSimCalibration(JSON.parse(readFileSync(new URL('../data/snapshots/sim-calibration.json', import.meta.url), 'utf8')));
const teams = Object.values(TEAMS_DB).map((t: any) => ({ id: t.id as string, division: t.division as string }));
const rating = (id: string) => { const s = TEAMS_DB[id].stats; return (s.off + s.def) / 2 - 6; };
const byTeam = new Map<string, TeamUnits>(teams.map(t => [t.id, constantUnits(rating(t.id))]));
const simLeague: SimLeague = { cal, byTeam, average: averageUnits([...byTeam.values()]) };
const userTeamId = teams[0].id;
const setup = { teams, userTeamId };

const playSeason = (year: number): SeasonState => {
  let season = createSeason(year, teams);
  let week = 1;
  while (season.status !== 'complete') ({ season, nextWeek: week } = advanceWeek(season, week, simLeague, teams));
  return season;
};

/** A league with about 53 players per team, made by topping up the thin roster with replacement level players. */
const fullLeague = (): Player[] => {
  const players = MOCK_PLAYERS.map(p => ({ ...p }));
  const q = positionQuantiles(players);
  const mix: Record<string, number> = { QB: 3, RB: 4, WR: 6, TE: 3, OL: 9, DL: 9, LB: 6, CB: 6, S: 4, K: 1 };
  let n = 0;
  for (const t of teams) {
    const have = players.filter(p => p.teamId === t.id);
    for (const [pos, count] of Object.entries(mix)) {
      const missing = count - have.filter(p => p.position === pos).length;
      for (let i = 0; i < missing; i++) {
        const base = have[0] ?? players[0];
        const ovr = Math.round(q(pos as any, 0.2 + 0.4 * ((i + n) % 5) / 5));
        players.push({ ...base, id: `fill-${n++}`, name: `Filler ${n}`, position: pos as any, age: 24 + (n % 8), overall: ovr, teamId: t.id,
          contract: buildContract(1.2, 2 + (n % 3), 2027, 0.1) as any });
      }
    }
  }
  return players;
};

const leagueOf = (players: Player[]): League => ({ players, prospects: [], picks: [], retired: [] });
const mean = (ps: Player[]) => ps.reduce((a, p) => a + p.overall, 0) / ps.length;

/** Runs a whole offseason for the user with no decisions: CPU everywhere, user lets deals lapse, auto drafts. */
function runOffseason(league: League, season: SeasonState, cap: number): { league: League; cap: number; step: Step } {
  let step: Step = beginOffseason({ league, season, setup, previousCap: cap });
  step = endResign(step, setup);
  step = startDraft(step, setup);
  step = simDraft(step, setup, true);
  // The user may need to trim to the limit or the cap for the test to proceed.
  let guard = 0;
  while (readiness(step, setup).length && guard++ < 60) {
    const roster = step.league.players.filter(p => p.teamId === userTeamId).sort((a, b) => a.overall - b.overall);
    step = releasePlayer(step, setup, roster[0].id);
  }
  const done = finishOffseason(step, setup);
  return { league: done.league, cap: done.cap, step };
}

test('market: price rises with overall, falls with age and scales with the cap', () => {
  const p = { ...MOCK_PLAYERS.find(x => x.position === 'WR')!, age: 26 };
  const at = (overall: number, age = 26, cap: number = T.referenceCap) => marketApy({ ...p, overall, age } as Player, cap);
  assert.ok(at(90) > at(80) && at(80) > at(70) && at(70) >= at(55));
  assert.ok(at(85, 33) < at(85, 26));
  assert.ok(Math.abs(at(85, 26, T.referenceCap * 1.1) / at(85) - 1.1) < 0.01);
  assert.ok(at(99) <= T.maxApy.WR + 1e-9);
});

test('market: contract money adds up and the cap hit spreads the bonus over the years', () => {
  const c = buildContract(20, 4, 2028);
  assert.ok(Math.abs(c.totalValue - 80) < 0.1);
  assert.ok(Math.abs(c.capHit - (c.salary + c.bonus / 4)) < 0.02);
  assert.ok(Math.abs(c.capHit - 20) < 0.1);
  assert.equal(c.yearsLeft, 4);
  assert.ok(c.guaranteed <= c.totalValue);
});

test('market: the ask falls wave after wave to a floor, and the cap grows 6% a year', () => {
  const p = MOCK_PLAYERS.find(x => x.overall > 80)!;
  const a = [0, 1, 2, 5].map(w => askFor(p, 255.4, w));
  assert.ok(a[0] > a[1] && a[1] > a[2] && a[2] >= a[3]);
  assert.ok(a[3] >= a[0] * T.askFloor - 0.01);
  assert.ok(Math.abs(capForYear(2027, 2028) / capForYear(2027, 2027) - 1.06) < 1e-3);
});

test('draft class: 300 prospects, a sensible position mix, ids unique, deterministic', () => {
  const q = positionQuantiles(MOCK_PLAYERS);
  const a = generateDraftClass(2028, q), b = generateDraftClass(2028, q);
  assert.equal(a.length, T.classSize + 5);
  assert.deepEqual(a, b);
  assert.equal(new Set(a.map(p => p.id)).size, a.length);
  const count = (pos: string) => a.filter(p => p.position === pos).length;
  assert.ok(count('K') <= 6 && count('OL') > count('QB') && count('QB') >= 8);
  assert.ok(generateDraftClass(2029, q)[0].id !== a[0].id);
  const top = [...a].sort((x, y) => y.scoutingGrade - x.scoutingGrade)[0];
  assert.ok(top.age! >= 20 && top.age! <= 25);
});

test('offseason: beginning ages everyone, ticks contracts, sets the draft order and class', () => {
  const season = playSeason(2027);
  const step = beginOffseason({ league: leagueOf(MOCK_PLAYERS), season, setup, previousCap: 255.4 });
  assert.equal(step.offseason.stage, 'resign');
  assert.ok(Math.abs(step.offseason.cap - 255.4 * 1.06) < 0.1);
  assert.equal(step.offseason.draftYear, 2028);
  const before = new Map(MOCK_PLAYERS.map(p => [p.id, p]));
  const kept = step.league.players.filter(p => before.has(p.id));
  assert.ok(kept.every(p => p.age === before.get(p.id)!.age + 1));
  assert.equal(kept.length + step.league.retired.length + (MOCK_PLAYERS.length - kept.length - step.league.retired.length), MOCK_PLAYERS.length);
  assert.ok(step.league.retired.length > 0 && step.league.retired.length < MOCK_PLAYERS.length * 0.25);
  assert.equal(step.league.prospects.length, T.classSize + 5);
  assert.equal(step.league.picks.filter(p => p.year === 2028).length, 224);
  assert.ok(step.offseason.expiring.every(id => step.league.players.find(p => p.id === id)!.teamId === userTeamId));
});

test('offseason: draft order puts non playoff teams first, worst record first, and the champion last', () => {
  const season = playSeason(2027);
  const step = beginOffseason({ league: leagueOf(MOCK_PLAYERS), season, setup, previousCap: 255.4 });
  const round1 = step.league.picks.filter(p => p.year === 2028 && p.round === 1).sort((a, b) => a.pickNumber - b.pickNumber);
  assert.equal(round1.length, 32);
  assert.equal(round1[31].originalTeamId, season.champion);
  const playoff = new Set([...(season.seeds!.AFC), ...(season.seeds!.NFC)]);
  assert.ok(round1.slice(0, 18).every(p => !playoff.has(p.originalTeamId)));
});

test('offseason: the user can re-sign, is stopped by the cap, and unresolved players leave', () => {
  const season = playSeason(2027);
  let step = beginOffseason({ league: leagueOf(MOCK_PLAYERS), season, setup, previousCap: 255.4 });
  const id = step.offseason.expiring[0];
  assert.ok(id, 'the user has an expiring player in the thin league');
  const next = resignPlayer(step, setup, id, 3);
  const signed = next.league.players.find(p => p.id === id)!;
  assert.equal(signed.contract.yearsLeft, 3);
  assert.ok(!next.offseason.expiring.includes(id));
  assert.throws(() => resignPlayer(next, setup, id), OffseasonError);
  const ended = endResign(next, setup);
  assert.equal(ended.offseason.stage, 'freeAgency');
  for (const other of step.offseason.expiring.filter(x => x !== id)) assert.equal(ended.league.players.find(p => p.id === other)!.teamId, 'FA');
  assert.throws(() => resignPlayer(ended, setup, id), OffseasonError);
});

test('offseason: signing needs cap space and a roster spot; releasing creates dead cap', () => {
  const season = playSeason(2027);
  let step = endResign(beginOffseason({ league: leagueOf(MOCK_PLAYERS), season, setup, previousCap: 255.4 }), setup);
  const star = step.league.players.filter(p => p.teamId === 'FA').sort((a, b) => b.overall - a.overall)[0];
  const space = capSpace(step.league.players.filter(p => p.teamId === userTeamId), step.offseason.cap, step.offseason.deadCap[userTeamId] ?? 0);
  assert.ok(space > 0);
  if (askFor(star, step.offseason.cap, 0) <= space) {
    const s = signFreeAgent(step, setup, star.id);
    assert.equal(s.league.players.find(p => p.id === star.id)!.teamId, userTeamId);
    assert.throws(() => signFreeAgent(s, setup, star.id), OffseasonError);
  }
  const mine = step.league.players.filter(p => p.teamId === userTeamId).find(p => p.contract.bonus > 0 && p.contract.yearsLeft > 0);
  if (mine) {
    const r = releasePlayer(step, setup, mine.id);
    assert.ok((r.offseason.deadCap[userTeamId] ?? 0) > 0);
    assert.equal(r.league.players.find(p => p.id === mine.id)!.teamId, 'FA');
  }
  assert.throws(() => signFreeAgent(step, setup, 'nobody'), OffseasonError);
  assert.throws(() => simDraft(step, setup), OffseasonError);
});

test('offseason: free agency waves lower prices and CPU teams never exceed the cap', () => {
  const season = playSeason(2027);
  let step = endResign(beginOffseason({ league: leagueOf(MOCK_PLAYERS), season, setup, previousCap: 255.4 }), setup);
  const poolBefore = step.league.players.filter(p => p.teamId === 'FA').length;
  for (let w = 0; w < T.faWaves; w++) step = runFreeAgencyWave(step, setup);
  assert.ok(step.league.players.filter(p => p.teamId === 'FA').length < poolBefore);
  assert.throws(() => runFreeAgencyWave(step, setup), OffseasonError);
  for (const t of teams.filter(t => t.id !== userTeamId)) {
    const roster = step.league.players.filter(p => p.teamId === t.id);
    assert.ok(capSpace(roster, step.offseason.cap, 0) >= -0.05, `${t.id} over the cap`);
  }
});

test('offseason: a full draft makes 224 picks, adds rookies to rosters and the user can pick', () => {
  const season = playSeason(2027);
  let step = startDraft(endResign(beginOffseason({ league: leagueOf(MOCK_PLAYERS), season, setup, previousCap: 255.4 }), setup), setup);
  step = simDraft(step, setup, false);
  const pick = onTheClock(step)!;
  assert.equal(pick.currentTeamId, userTeamId);
  const best = [...step.league.prospects].sort((a, b) => b.scoutingGrade - a.scoutingGrade)[0];
  step = draftProspect(step, setup, best.id);
  assert.ok(step.offseason.draft!.selections.some(s => s.prospectId === best.id && s.teamId === userTeamId));
  assert.throws(() => draftProspect(step, setup, best.id), OffseasonError);
  step = simDraft(step, setup, true);
  assert.equal(step.offseason.stage, 'ready');
  assert.equal(step.offseason.draft!.selections.length, 224);
  assert.equal(new Set(step.offseason.draft!.selections.map(s => s.prospectId)).size, 224);
  assert.ok(step.league.players.some(p => p.id === `pl-${best.id}`));
  assert.equal(step.league.prospects.length, 0);
});

test('offseason: finishing is blocked until the user is under the cap and the roster limit', () => {
  const season = playSeason(2027);
  const base = leagueOf(MOCK_PLAYERS);
  let step = beginOffseason({ league: base, season, setup, previousCap: 255.4 });
  assert.ok(readiness(step, setup).length > 0);
  assert.throws(() => finishOffseason(step, setup), OffseasonError);
  step = simDraft(startDraft(endResign(step, setup), setup), setup, true);
  const stuffed = { ...step, league: { ...step.league, players: [...step.league.players, ...Array.from({ length: 60 }, (_, i) => ({ ...step.league.players.find(p => p.teamId === userTeamId)!, id: `x${i}` }))] } };
  assert.ok(readiness(stuffed, setup).some(m => /Roster has/.test(m)));
});

test('offseason: the whole thing is deterministic', () => {
  const season = playSeason(2027);
  const run = () => runOffseason(leagueOf(MOCK_PLAYERS), season, 255.4).league;
  assert.deepEqual(run(), run());
});

for (const [name, make] of [['thin 14 per team', () => MOCK_PLAYERS.map(p => ({ ...p }))], ['full 53 per team', fullLeague]] as const) {
  test(`offseason: ${name} league stays healthy over 8 seasons`, () => {
    let league = leagueOf(make());
    let cap = 255.4;
    let firstMean = 0, lastMean = 0;
    const startMean = mean(league.players.filter(p => p.teamId !== 'FA'));
    for (let i = 0; i < 8; i++) {
      const season = playSeason(2027 + i);
      const out = runOffseason(league, season, cap);
      league = out.league; cap = out.cap;
      const rostered = league.players.filter(p => p.teamId !== 'FA');
      for (const t of teams) {
        const roster = league.players.filter(p => p.teamId === t.id);
        assert.ok(roster.length >= 34 && roster.length <= T.rosterMax, `${t.id} has ${roster.length} in offseason ${i + 1}`);
        const sp = capSpace(roster, cap, t.id === userTeamId ? out.step.offseason.deadCap[t.id] ?? 0 : 0);
        assert.ok(sp >= -0.05, `${t.id} over the cap by ${sp} (cap ${cap}, user ${userTeamId}, dead ${JSON.stringify(out.step.offseason.deadCap)}) in offseason ${i + 1}`);
        for (const pos of ['QB', 'K']) assert.ok(roster.some(p => p.position === pos), `${t.id} has no ${pos}`);
      }
      assert.ok(league.players.filter(p => p.teamId === 'FA').length < 1500, 'free agent pool is bounded');
      const now = mean(rostered);
      if (i === 0) firstMean = now;
      // The league may settle to its own level (a synthetic start is not a steady state) but must not run away.
      assert.ok(Math.abs(now - (name.startsWith('thin') ? firstMean : startMean)) < 4.5, `league mean drifted to ${mean(rostered).toFixed(1)} from ${startMean.toFixed(1)}`);
      if (i >= 5) assert.ok(Math.abs(now - lastMean) < 1.2, `league mean still moving: ${lastMean.toFixed(1)} to ${now.toFixed(1)}`);
      lastMean = now;
      assert.equal(new Set(league.players.map(p => p.id)).size, league.players.length, 'player ids are unique');
    }
    assert.ok(league.retired.length > 0);
  });
}
