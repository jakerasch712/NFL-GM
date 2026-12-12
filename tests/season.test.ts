import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TEAMS_DB } from '../constants';
import { parseSimCalibration } from '../engine/simCalibration';
import { averageUnits, constantUnits, TeamUnits } from '../engine/sim';
import {
  advanceWeek, computeStandings, createSeason, divisionRanks, FINAL_WEEK, gameFor, generateSchedule, recordCoachedResult, recordText,
  seasonOutcome, SeasonGame, SeasonState, SimLeague, validateSchedule, winnerOf
} from '../engine/season';

const cal = parseSimCalibration(JSON.parse(readFileSync(new URL('../data/snapshots/sim-calibration.json', import.meta.url), 'utf8')));
const teams = Object.values(TEAMS_DB).map((t: any) => ({ id: t.id as string, division: t.division as string }));
const rating = (id: string) => { const s = TEAMS_DB[id].stats; return (s.off + s.def) / 2 - 6; };
const byTeam = new Map<string, TeamUnits>(teams.map(t => [t.id, constantUnits(rating(t.id))]));
const league: SimLeague = { cal, byTeam, average: averageUnits([...byTeam.values()]) };

const game = (week: number, homeId: string, awayId: string, homeScore?: number, awayScore?: number): SeasonGame => ({
  id: `t-${week}-${awayId}@${homeId}`, week, kind: 'regular', homeId, awayId, played: homeScore !== undefined, homeScore, awayScore
});

test('schedule: every year gives 17 games, one bye in weeks 5 to 14 and 8 or 9 home games per team', () => {
  for (const year of [2027, 2028, 2029, 2030, 2031, 2032]) {
    const games = generateSchedule(year, teams);
    assert.equal(games.length, 272);
    assert.deepEqual(validateSchedule(games, teams), [], `year ${year}`);
    assert.equal(new Set(games.map(g => g.id)).size, 272);
  }
});

test('schedule: division rivals meet twice, week 18 is all division games and the formula gives 14 distinct opponents', () => {
  const games = generateSchedule(2027, teams);
  const division = (id: string) => TEAMS_DB[id].division;
  for (const g of games.filter(x => x.week === 18)) assert.equal(division(g.homeId), division(g.awayId));
  assert.equal(games.filter(g => g.week === 18).length, 16);
  for (const t of teams) {
    const mine = games.filter(g => g.homeId === t.id || g.awayId === t.id);
    const opponents = mine.map(g => (g.homeId === t.id ? g.awayId : g.homeId));
    assert.equal(new Set(opponents).size, 14, t.id);
    const rivals = teams.filter(o => o.id !== t.id && o.division === t.division);
    for (const rival of rivals) {
      assert.equal(mine.filter(g => g.homeId === rival.id).length, 1, `${t.id} hosts ${rival.id} once`);
      assert.equal(mine.filter(g => g.awayId === rival.id).length, 1, `${t.id} visits ${rival.id} once`);
    }
  }
});

test('schedule: the same inputs give the same schedule and a new year gives a different one', () => {
  assert.deepEqual(generateSchedule(2027, teams), generateSchedule(2027, teams));
  assert.notDeepEqual(generateSchedule(2027, teams).map(g => g.id), generateSchedule(2028, teams).map(g => g.id));
});

test('standings: records, points, streak and the tiebreakers (head to head, then point differential)', () => {
  const ids = ['HOU', 'IND', 'JAX', 'TEN'];
  const games = [
    game(1, 'HOU', 'IND', 20, 10), game(2, 'JAX', 'HOU', 24, 17), game(3, 'IND', 'TEN', 30, 3), game(4, 'TEN', 'JAX', 10, 13),
    game(5, 'IND', 'JAX', 17, 14), game(6, 'HOU', 'TEN', 31, 0)
  ];
  const rows = computeStandings(games, teams, 2027);
  const row = (id: string) => rows.find(r => r.id === id)!;
  assert.equal(recordText(row('HOU')), '2-1');
  assert.equal(recordText(row('IND')), '2-1');
  assert.equal(recordText(row('JAX')), '2-1');
  assert.equal(row('HOU').pf, 68);
  assert.equal(row('HOU').streak, 'W1');
  assert.equal(row('TEN').streak, 'L3');
  // HOU, IND and JAX are all 2-1. In a three way tie there is no head to head step; division records are level
  // for the same reason, so the order falls to point differential.
  const order = ids.map(id => row(id)).sort((a, b) => a.divisionRank - b.divisionRank).map(r => r.id);
  assert.deepEqual(order.slice(0, 3), ['HOU', 'IND', 'JAX'].sort((a, b) => row(b).diff - row(a).diff));
  assert.equal(order[3], 'TEN');
});

test('standings: head to head decides a two team tie even when the other team has the better point differential', () => {
  // HOU and IND are both 1-1. IND has the far better differential (+39 against -29) but lost to HOU.
  const rows = computeStandings([game(1, 'HOU', 'IND', 10, 9), game(2, 'JAX', 'HOU', 30, 0), game(3, 'IND', 'TEN', 40, 0)], teams, 2027);
  const rank = (id: string) => rows.find(r => r.id === id)!.divisionRank;
  assert.equal(rank('JAX'), 1);
  assert.ok(rank('HOU') < rank('IND'), 'HOU beat IND head to head');
  assert.equal(rank('TEN'), 4);
});

test('standings: each conference seeds 4 division winners then 3 wild cards, winners first', () => {
  const rows = computeStandings([], teams, 2027);
  for (const conf of ['AFC', 'NFC']) {
    const seeded = rows.filter(r => r.conference === conf && r.seed !== undefined).sort((a, b) => a.seed! - b.seed!);
    assert.equal(seeded.length, 7);
    assert.deepEqual(seeded.map(r => r.seed), [1, 2, 3, 4, 5, 6, 7]);
    assert.ok(seeded.slice(0, 4).every(r => r.divisionRank === 1));
    assert.ok(seeded.slice(4).every(r => r.divisionRank > 1));
  }
});

/** Plays a whole season through advanceWeek, the way the Advance Week button does. */
const playSeason = (year = 2027, from?: SeasonState) => {
  let season = from ?? createSeason(year, teams);
  let week = 1;
  const weeks: number[] = [];
  while (season.status !== 'complete') {
    const result = advanceWeek(season, week, league, teams);
    season = result.season; week = result.nextWeek; weeks.push(week);
    assert.ok(weeks.length < 40, 'season never ends');
  }
  return { season, weeks };
};

test('season: a full year plays every game, builds 13 playoff games in 4 rounds and crowns one champion', () => {
  const { season, weeks } = playSeason();
  assert.equal(season.status, 'complete');
  assert.ok(season.games.every(g => g.played && g.homeScore !== undefined));
  assert.equal(season.games.filter(g => g.kind === 'regular').length, 272);
  const rounds = ['wildcard', 'divisional', 'conference', 'superbowl'].map(k => season.games.filter(g => g.kind === k).length);
  assert.deepEqual(rounds, [6, 4, 2, 1]);
  assert.equal(weeks[weeks.length - 1], FINAL_WEEK);
  const final = season.games.find(g => g.kind === 'superbowl')!;
  assert.equal(final.neutral, true);
  assert.equal(season.champion, winnerOf(final));
  assert.ok(season.games.filter(g => g.kind !== 'regular').every(g => g.homeScore !== g.awayScore), 'no tied playoff game');
  // Higher seed hosts in the wild card round and the bye team plays in the divisional round.
  const seeds = season.seeds!;
  assert.ok(season.games.filter(g => g.kind === 'wildcard').every(g => !g.neutral));
  for (const conf of ['AFC', 'NFC'] as const) assert.ok(season.games.some(g => g.kind === 'divisional' && g.homeId === seeds[conf][0]));
  assert.ok(!season.games.some(g => g.kind === 'wildcard' && (g.homeId === seeds.AFC[0] || g.awayId === seeds.AFC[0])), 'seed 1 has a bye');
});

test('season: the same league and year always give the same champion and scores', () => {
  const a = playSeason(2027).season, b = playSeason(2027).season;
  assert.deepEqual(a.games.map(g => [g.id, g.homeScore, g.awayScore]), b.games.map(g => [g.id, g.homeScore, g.awayScore]));
  assert.equal(a.champion, b.champion);
});

test('season: stronger teams win more, and the totals balance (wins equal losses, points for equal points against)', () => {
  const { season } = playSeason(2027);
  const rows = computeStandings(season.games, teams, season.year);
  assert.equal(rows.reduce((s, r) => s + r.w, 0), rows.reduce((s, r) => s + r.l, 0));
  assert.equal(rows.reduce((s, r) => s + r.pf, 0), rows.reduce((s, r) => s + r.pa, 0));
  assert.ok(rows.every(r => r.w + r.l + r.t === 17));
  const sorted = [...rows].sort((a, b) => rating(b.id) - rating(a.id));
  const avgWins = (list: typeof rows) => list.reduce((s, r) => s + r.w + r.t / 2, 0) / list.length;
  assert.ok(avgWins(sorted.slice(0, 8)) > avgWins(sorted.slice(-8)) + 1.5, `top ${avgWins(sorted.slice(0, 8))} bottom ${avgWins(sorted.slice(-8))}`);
  const points = rows.reduce((s, r) => s + r.pf, 0) / (rows.length * 17);
  assert.ok(points > 17 && points < 29, `points per team game ${points}`);
});

test('season: advancing weeks one at a time matches catching up in one call, and a skipped week is simulated', () => {
  let season = createSeason(2027, teams);
  const step = advanceWeek(advanceWeek(season, 1, league, teams).season, 2, league, teams);
  const jump = advanceWeek(season, 2, league, teams);
  assert.deepEqual(step.season.games, jump.season.games);
  assert.equal(jump.nextWeek, 3);
  assert.ok(jump.season.games.filter(g => g.week <= 2).every(g => g.played));
  assert.ok(jump.season.games.filter(g => g.week > 2).every(g => !g.played));
});

test('season: a coached result is stored from the right side, once, and the engine does not replay it', () => {
  const season = createSeason(2027, teams);
  const away = season.games.find(g => g.week === 1)!;
  const recorded = recordCoachedResult(season, away.awayId, 1, 27, 20);
  const stored = recorded.games.find(g => g.id === away.id)!;
  assert.deepEqual([stored.awayScore, stored.homeScore, stored.source], [27, 20, 'coached']);
  assert.equal(recordCoachedResult(recorded, away.awayId, 1, 3, 40), recorded, 'second call changes nothing');
  const after = advanceWeek(recorded, 1, league, teams).season.games.find(g => g.id === away.id)!;
  assert.deepEqual([after.awayScore, after.homeScore], [27, 20]);
  // A team on its bye has no game.
  const bye = teams.find(t => !gameFor(season, t.id, 5))!;
  assert.equal(gameFor(season, bye.id, 5), undefined);
  assert.equal(recordCoachedResult(season, bye.id, 5, 10, 7), season);
});

test('season: outcome text and next season same place opponents follow the standings', () => {
  const { season } = playSeason(2027);
  assert.equal(seasonOutcome(season, season.champion!), 'Won the Super Bowl');
  const missed = teams.find(t => !season.seeds!.AFC.includes(t.id) && !season.seeds!.NFC.includes(t.id))!;
  assert.equal(seasonOutcome(season, missed.id), 'Missed the playoffs');
  const ranks = divisionRanks(season, teams);
  for (const division of new Set(teams.map(t => t.division))) {
    assert.deepEqual(teams.filter(t => t.division === division).map(t => ranks[t.id]).sort(), [1, 2, 3, 4]);
  }
  const next = createSeason(2028, teams, ranks);
  assert.deepEqual(validateSchedule(next.games, teams), []);
});

// ---- franchise level loop ----------------------------------------------------------------------------------------
import { advanceFranchise, advanceLabel, applyRecords, startNextSeason } from '../engine/season';
import { LeaguePhase } from '../types';
import type { LeagueState } from '../types';

const franchiseLeague = league; // ratings from the team table keep this fast and independent of roster data
const baseLeagueState: LeagueState = { currentPhase: LeaguePhase.REGULAR_SEASON, week: 1, year: 2027, salaryCap: 255.4, difficulty: 'Simulation' };

test('franchise: Advance Week walks weeks 1 to 22 through the phases, simulates the player game and records one history line', () => {
  const me = 'HOU';
  let season = createSeason(2027, teams);
  let teamsState: Record<string, any> = TEAMS_DB;
  let leagueState = baseLeagueState;
  let history: any[] = [];
  const phases: string[] = [];
  const byeWeek = (() => { for (let w = 1; w <= 18; w++) if (!gameFor(season, me, w)) return w; return 0; })();
  let sawByeWithoutResult = false, sawResult = 0;
  for (let i = 0; i < 30 && season.status !== 'complete'; i++) {
    const week = leagueState.week;
    const out = advanceFranchise({ season, teams: teamsState, leagueState, seasonHistory: history, selectedTeamId: me, league: franchiseLeague });
    season = out.season; leagueState = out.leagueState; history = out.seasonHistory;
    teamsState = applyRecords(teamsState, season);
    phases.push(`${week}:${leagueState.currentPhase}`);
    if (week === byeWeek && out.userResult === null) sawByeWithoutResult = true;
    if (out.userResult) { sawResult++; assert.equal(out.userResult.week, week); }
  }
  assert.ok(byeWeek >= 5 && byeWeek <= 14);
  assert.ok(sawByeWithoutResult, 'a bye produces no game result');
  assert.ok(sawResult >= 17, 'every game the player did not coach is simulated and reported');
  assert.equal(phases[0], `1:${LeaguePhase.REGULAR_SEASON}`);
  assert.equal(phases[17], `18:${LeaguePhase.PLAYOFFS}`);
  assert.ok(phases.includes(`21:${LeaguePhase.SUPER_BOWL}`));
  assert.equal(season.status, 'complete');
  assert.equal(history.length, 1);
  assert.equal(history[0].year, 2027);
  assert.equal(history[0].champion, season.champion);
  const record = teamsState[me].record.split('-').map(Number);
  assert.equal(record[0] + record[1] + record[2], 17);
  assert.equal(advanceLabel(season, 22), 'START 2028 SEASON');
});

test('franchise: starting the next season resets records, moves the year and builds a valid new schedule', () => {
  let season = createSeason(2027, teams);
  let leagueState = baseLeagueState;
  let teamsState: Record<string, any> = TEAMS_DB;
  let history: any[] = [];
  while (season.status !== 'complete') {
    const out = advanceFranchise({ season, teams: teamsState, leagueState, seasonHistory: history, selectedTeamId: 'HOU', league: franchiseLeague });
    season = out.season; leagueState = out.leagueState; history = out.seasonHistory;
  }
  teamsState = applyRecords(teamsState, season);
  assert.throws(() => startNextSeason(createSeason(2027, teams), teamsState, leagueState), /not over/);
  const next = startNextSeason(season, teamsState, leagueState);
  assert.equal(next.season.year, 2028);
  assert.equal(next.leagueState.week, 1);
  assert.equal(next.leagueState.currentPhase, LeaguePhase.REGULAR_SEASON);
  assert.ok(Object.values(next.teams).every((t: any) => t.record === '0-0-0'));
  assert.deepEqual(validateSchedule(next.season.games, teams), []);
});

test('franchise: applyRecords returns the same object when nothing changed', () => {
  const fresh = applyRecords(TEAMS_DB, createSeason(2027, teams));
  assert.equal(applyRecords(fresh, createSeason(2027, teams)), fresh);
});
