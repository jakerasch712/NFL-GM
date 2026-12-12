import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSimCalibration } from '../engine/simCalibration';
import { constantUnits, createSimContext, simulateGame } from '../engine/sim';
import { createRng, shiftProbability } from '../engine/sim/rng';
import { runBacktest } from '../engine/sim/backtest';

const cal = parseSimCalibration(JSON.parse(readFileSync(new URL('../data/snapshots/sim-calibration.json', import.meta.url), 'utf8')));
const average = constantUnits(70);
const context = (home = average, away = average) => createSimContext({ cal, home: { id: 'H', units: home }, away: { id: 'A', units: away }, leagueAverage: average });

test('rng: same seed gives the same sequence and different seeds differ', () => {
  const a = createRng('seed'), b = createRng('seed'), c = createRng('other');
  const first = Array.from({ length: 5 }, () => a.next());
  assert.deepEqual(first, Array.from({ length: 5 }, () => b.next()));
  assert.notDeepEqual(first, Array.from({ length: 5 }, () => c.next()));
  assert.ok(first.every(value => value >= 0 && value < 1));
});

test('rng: fork is independent of how much the parent has been used', () => {
  const fresh = createRng('x');
  const used = createRng('x');
  for (let i = 0; i < 50; i++) used.next();
  assert.equal(fresh.fork('label').next(), used.fork('label').next());
  assert.notEqual(fresh.fork('one').next(), fresh.fork('two').next());
});

test('rng: shiftProbability is neutral at zero and monotonic', () => {
  assert.ok(Math.abs(shiftProbability(0.3, 0) - 0.3) < 1e-9);
  assert.ok(shiftProbability(0.3, 1) > 0.3 && shiftProbability(0.3, -1) < 0.3);
});

test('game: the same seed replays the same game, different seeds differ', () => {
  const ctx = context();
  const a = simulateGame('seed-1', ctx, { keepEvents: true });
  const b = simulateGame('seed-1', ctx, { keepEvents: true });
  const c = simulateGame('seed-2', ctx, { keepEvents: true });
  assert.deepEqual(a.events, b.events);
  assert.deepEqual(a.state.score, b.state.score);
  assert.notDeepEqual(a.events.map(e => e.yards), c.events.map(e => e.yards));
});

test('game: state invariants hold on every snap of many games', () => {
  const ctx = context();
  const legalScores = new Set([0, 1, 2, 3, 6, 7, 8]);
  for (let g = 0; g < 60; g++) {
    const { state, events } = simulateGame(`inv-${g}`, ctx, { keepEvents: true });
    assert.ok(state.final, 'every game finishes');
    assert.ok(events.length > 80 && events.length < ctx.tuning.maxSnapsPerGame);
    let lastQuarter = 1;
    for (const e of events) {
      assert.ok(e.ballOn >= 1 && e.ballOn <= 99, `ball on ${e.ballOn}`);
      assert.ok(e.down >= 1 && e.down <= 4);
      assert.ok(e.distance >= 1 && e.distance <= 99);
      assert.ok(e.clockBefore >= 0 && e.clockBefore <= 900);
      assert.ok(e.secondsUsed >= 0);
      assert.ok(e.quarter >= lastQuarter, 'quarters never go backwards');
      lastQuarter = e.quarter;
      if (e.points) assert.ok(legalScores.has(e.points.total), `points ${e.points.total}`);
    }
    assert.ok(state.score.home >= 0 && state.score.away >= 0);
  }
});

test('game: every drive ends with a known result and totals add up', () => {
  const { state, events } = simulateGame('drives', context(), { keepEvents: true });
  const results = events.filter(e => e.driveResult).length;
  assert.equal(results, state.stats.home.drives + state.stats.away.drives);
  assert.ok(results >= 12 && results <= 40, `${results} drives`);
});

test('game: a much stronger team wins most games and a mirror matchup is close to even', () => {
  const strong = constantUnits(90), weak = constantUnits(50);
  let strongWins = 0, evenHomeWins = 0;
  const games = 150;
  for (let g = 0; g < games; g++) {
    const mismatch = simulateGame(`mm-${g}`, context(strong, weak));
    if (mismatch.state.score.home > mismatch.state.score.away) strongWins++;
    const even = simulateGame(`even-${g}`, context());
    if (even.state.score.home > even.state.score.away) evenHomeWins++;
  }
  assert.ok(strongWins / games > 0.8, `strong team won ${strongWins} of ${games}`);
  assert.ok(evenHomeWins / games > 0.35 && evenHomeWins / games < 0.75, `home won ${evenHomeWins} of ${games}`);
});

test('backtest: a small run reproduces the headline NFL totals within broad tolerance', () => {
  const { rows, unfinished } = runBacktest(cal, 400, 'unit-test');
  assert.equal(unfinished, 0);
  const row = (name: string) => rows.find(r => r.metric === name)!;
  for (const name of ['Plays per team game', 'Completion rate', 'Sack rate', 'Yards per carry', 'Yards per completion']) {
    const r = row(name);
    // Tolerances are scaled for the smaller sample, so these are the same checks the full backtest makes.
    assert.ok(Math.abs(r.simulated - r.target) <= r.tolerance, `${name}: sim ${r.simulated} vs ${r.target}`);
  }
  const points = row('Points per team game');
  assert.ok(Math.abs(points.simulated - points.target) < 3, `points ${points.simulated}`);
});
