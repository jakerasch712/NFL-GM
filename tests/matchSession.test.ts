import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSimCalibration } from '../engine/simCalibration';
import { constantUnits, createGame, stepGame } from '../engine/sim';
import {
  addEventToStats, adjustUnits, awardChallenge, buildMatchContext, coachBonusPoints, conditionsFromWeather, emptySideStats,
  playToCall, toGameEvent, winProbability
} from '../engine/sim/session';
import { NEUTRAL_CONDITIONS } from '../engine/sim';

const cal = parseSimCalibration(JSON.parse(readFileSync(new URL('../data/snapshots/sim-calibration.json', import.meta.url), 'utf8')));
const clear = { passModifier: 1, rushModifier: 1, fumbleRisk: 0.015, kickingModifier: 1, windSpeed: 6 };
const average = constantUnits(70);
const context = () => buildMatchContext({ cal, homeId: 'H', awayId: 'A', homeUnits: average, awayUnits: average, leagueAverage: average, weather: clear });

test('session: play book names map to engine calls', () => {
  assert.deepEqual(playToCall({ name: 'Inside Zone', type: 'Run' }), { kind: 'run' });
  assert.deepEqual(playToCall({ name: 'Four Verticals', type: 'Pass' }), { kind: 'pass', depth: 'deep' });
  assert.deepEqual(playToCall({ name: 'Unknown Concept', type: 'Pass' }), { kind: 'pass', depth: undefined });
  assert.deepEqual(playToCall({ name: 'Punt', type: 'Special' }), { kind: 'punt' });
  assert.deepEqual(playToCall({ name: 'Field Goal', type: 'Special' }), { kind: 'fieldGoal' });
});

test('session: clear weather is neutral, bad weather hurts passing and kicking and raises fumbles', () => {
  assert.deepEqual(conditionsFromWeather(clear), { ...NEUTRAL_CONDITIONS, kickLogitShift: 0 });
  const snow = conditionsFromWeather({ passModifier: 0.82, rushModifier: 1.15, fumbleRisk: 0.03, kickingModifier: 0.8, windSpeed: 18 });
  assert.ok(snow.passLogitShift < 0 && snow.rushLogitShift > 0 && snow.kickLogitShift < 0 && snow.fumbleMultiplier === 2);
});

test('session: coaching bonus applies only in its situation and units adjust without mutating', () => {
  const edge = { prepScore: 85, redZonePerk: true, thirdDownPerk: true };
  assert.equal(coachBonusPoints(edge, { ballOn: 30, down: 1, distance: 10 }), 4);
  assert.equal(coachBonusPoints(edge, { ballOn: 85, down: 3, distance: 3 }), 13);
  const before = constantUnits(70);
  const after = adjustUnits(before, { qb: 5, offense: 2 });
  assert.equal(before.qb, 70);
  assert.equal(after.qb, 77); assert.equal(after.rb, 72); assert.equal(after.coverage, 70);
});

test('session: a full game played snap by snap through the session helpers is consistent', () => {
  const ctx = context();
  let state = createGame('fixture', ctx);
  let stats = { home: emptySideStats(), away: emptySideStats() };
  let scores = 0;
  while (!state.final && state.playNumber < 400) {
    // The user (home) calls a pass or run when on offense; the CPU calls otherwise.
    const call = state.possession === 'home' ? playToCall({ name: 'Inside Zone', type: state.down % 2 ? 'Run' : 'Pass' }) : undefined;
    const step = stepGame(state, ctx, { call: state.down === 4 ? undefined : call });
    state = step.state;
    stats[step.event.offense] = addEventToStats(stats[step.event.offense], step.event);
    const feed = toGameEvent(step.event);
    assert.equal(feed.isScore, step.event.points !== undefined);
    if (feed.isScore) scores++;
  }
  assert.ok(state.final);
  assert.ok(scores > 0);
  const homeYards = stats.home.passYds + stats.home.rushYds;
  assert.ok(homeYards > 0 && stats.home.passAtt > 0 && stats.home.passComp <= stats.home.passAtt);
});

test('session: challenge award and win probability behave', () => {
  const ctx = context();
  const state = createGame('wp', ctx);
  const awarded = awardChallenge({ ...state, ballOn: 40, down: 3, distance: 8 });
  assert.deepEqual([awarded.ballOn, awarded.down, awarded.distance], [46, 1, 10]);
  assert.equal(awardChallenge({ ...state, ballOn: 97 }).distance, 1);
  const even = winProbability({ ...state, possession: 'home' }, 'home', 900);
  assert.ok(even >= 50 && even <= 60);
  const late = { ...state, quarter: 4, clock: 30, score: { home: 21, away: 10 } };
  assert.ok(winProbability(late, 'home', 900) > 95);
  assert.equal(winProbability(late, 'home', 900) + winProbability(late, 'away', 900) <= 101, true);
});
