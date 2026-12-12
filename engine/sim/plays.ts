/**
 * Resolution of single plays. Every probability and yardage distribution comes from the calibration file
 * (nflverse play by play); team strength only moves them through `Edges` (see units.ts and tuning.ts).
 * Pure functions: all randomness comes from the Rng passed in.
 */
import {
  airYardsBucket, distBucket, fieldBucket, fieldGoalMakeRate, sampleQuantiles, SimCalibration
} from '../simCalibration';
import { clamp, logit, Rng, shiftProbability, sigmoid } from './rng';
import { SimTuning } from './tuning';
import { Edges } from './units';
import { Conditions, PassDepth, TargetPosition } from './types';

export interface PlayEnv {
  cal: SimCalibration;
  tuning: SimTuning;
  conditions: Conditions;
  edges: Edges;
  /** Yards from the offense's own goal line. */
  ballOn: number;
  rng: Rng;
}

const yardsToEndZone = (ballOn: number) => 100 - ballOn;

/** Draws from a calibrated table, moved up or down by a log odds shift. Shift 0 reproduces the table exactly. */
function sampleShifted(q: [number, number][], rng: Rng, shift: number): number {
  const u = clamp(rng.next(), 1e-6, 1 - 1e-6);
  return sampleQuantiles(q, sigmoid(logit(u) + shift));
}

// ---------------------------------------------------------------------------
// Running plays
// ---------------------------------------------------------------------------

export interface RunResult { yards: number; touchdown: boolean; fumbleLost: boolean }

/**
 * A designed run. Yards come from the real yards per carry table. Inside the 3 yard line the real
 * touchdown rate applies instead (runs near the goal line are stuffed far more often than the table says).
 */
export function resolveRun(env: PlayEnv, yardsToFirstDown: number, down = 1): RunResult {
  const { cal, tuning, edges, rng } = env;
  const toGo = yardsToEndZone(env.ballOn);
  // Defenses play short yardage differently: use the real yards per carry table for this distance to go.
  const row = cal.rushing.byDistance.find(r => r.dist === distBucket(yardsToFirstDown));
  const table = (down === 1 ? row?.qFirst : down === 2 ? row?.qSecond : down === 3 ? row?.qThird : row?.qFourth ?? row?.qThird) ?? row?.q ?? cal.rushing.yardsPerCarry.q!;
  const shift = tuning.effects.runQuantileLogitPerPoint * edges.run + env.conditions.rushLogitShift;
  const fumbleLost = rng.chance(cal.rushing.fumbleLostRate * env.conditions.fumbleMultiplier);

  if (toGo <= 3) {
    const rate = cal.rushing.goalLine.touchdownRate ?? 0.5;
    if (rng.chance(shiftProbability(rate, shift))) return { yards: toGo, touchdown: true, fumbleLost };
    // Stopped short: a small gain or a loss, never a touchdown.
    const yards = Math.round(sampleShifted(table, rng, shift));
    return { yards: clamp(yards, -3, toGo - 1), touchdown: false, fumbleLost };
  }

  const yards = Math.round(sampleShifted(table, rng, shift));
  return yards >= toGo ? { yards: toGo, touchdown: true, fumbleLost } : { yards, touchdown: false, fumbleLost };
}

// ---------------------------------------------------------------------------
// Passing plays
// ---------------------------------------------------------------------------

export type PassResult =
  | { kind: 'scramble'; yards: number; touchdown: boolean; fumbleLost: boolean }
  | { kind: 'sack'; yards: number; fumbleLost: boolean }
  | { kind: 'completion'; yards: number; airYards: number; target: TargetPosition; touchdown: boolean; fumbleLost: boolean }
  | { kind: 'incompletion'; airYards: number; target: TargetPosition }
  | { kind: 'interception'; airYards: number; target: TargetPosition };

const DEPTH_BUCKETS: Record<PassDepth, string[]> = {
  short: ['behind_los', '0-4', '5-9'],
  medium: ['10-14', '15-19'],
  deep: ['20+']
};

/** Lowest air yards a bucket can hold. Must match the labels written by the ETL. */
/**
 * Air yards inside a bucket: uniform on its bounds, with the open ended buckets sized so the mean
 * equals the real mean air yards of that bucket (from the calibration).
 */
function sampleAirYards(label: string, airMean: number | null, rng: Rng): number {
  const bounds: Record<string, [number, number]> = { '0-4': [0, 4], '5-9': [5, 9], '10-14': [10, 14], '15-19': [15, 19] };
  let low: number, high: number;
  if (bounds[label]) [low, high] = bounds[label];
  else if (label === 'behind_los') { high = -1; low = airMean !== null ? high - 2 * (high - airMean) : -6; }
  else { low = 20; high = airMean !== null ? low + 2 * (airMean - low) : 40; }
  return Math.round(low + rng.next() * (high - low));
}

function pickTarget(env: PlayEnv): TargetPosition {
  const share = env.tuning.targetShare;
  return env.rng.weighted<TargetPosition>([{ item: 'WR', weight: share.WR }, { item: 'TE', weight: share.TE }, { item: 'RB', weight: share.RB }]);
}

/**
 * A dropback. Order of events: scramble, sack, then the throw (interception, completion or incompletion).
 * Rates are the real ones for the field zone and air yards bucket, moved by the matchup edges.
 */
export function resolvePass(env: PlayEnv, yardsToFirstDown: number, depth?: PassDepth, down = 1): PassResult {
  const { cal, tuning, edges, rng, conditions } = env;
  const toGo = yardsToEndZone(env.ballOn);
  const zone = cal.passing.byField.find(z => z.field === fieldBucket(toGo));
  const situation = cal.passing.byDistance.find(row => row.dist === distBucket(yardsToFirstDown));
  const passing = cal.passing;

  // Chance that a dropback with contact ends in a lost fumble, derived so the league wide total matches the calibration.
  const contactShare = passing.sackRate + (1 - passing.sackRate) * passing.completionRate;
  const fumbleGivenContact = (passing.fumbleLostRate / contactShare) * conditions.fumbleMultiplier;

  if (rng.chance(passing.scrambleRate)) {
    const yards = Math.round(sampleShifted(passing.scrambleYards.q!, rng, 0));
    const fumbleLost = rng.chance(cal.rushing.fumbleLostRate * conditions.fumbleMultiplier);
    return yards >= toGo ? { kind: 'scramble', yards: toGo, touchdown: true, fumbleLost } : { kind: 'scramble', yards, touchdown: false, fumbleLost };
  }

  const sackShift = tuning.effects.sackLogitPerPoint * edges.sack - conditions.passLogitShift * 0.5;
  // Sack odds: the real rate for this distance, moved by the field zone and the matchup.
  const downGroup = (['first', 'second', 'third', 'fourth'] as const)[clamp(down, 1, 4) - 1];
  const downRates = situation?.byDown?.[downGroup] ?? situation?.byDown?.third ?? null;
  const sackBase = downRates?.sackRate ?? situation?.sackRate ?? passing.sackRate;
  const sackZoneShift = zone?.sackRate != null ? logit(zone.sackRate) - logit(passing.sackRate) : 0;
  if (rng.chance(shiftProbability(sackBase, sackShift + sackZoneShift))) {
    return { kind: 'sack', yards: Math.round(sampleShifted(passing.sackYardsLost.q!, rng, 0)), fumbleLost: rng.chance(fumbleGivenContact) };
  }

  // Choose how deep the throw goes: the call's depth when given, else the real mix. Buckets beyond the end zone are not available.
  const allowed = depth ? DEPTH_BUCKETS[depth] : null;
  // The throw mix, completion and interception rates are those of this distance to go; the all down table fills thin cells.
  const overall = new Map(passing.byAirYards.map(b => [b.air, b]));
  const mix = (situation?.byAirYards.length ? situation.byAirYards : passing.byAirYards).map(cell => {
    const fallback = overall.get(cell.air)!;
    return {
      air: cell.air, n: cell.n, airMean: fallback.airMean,
      completionRate: cell.completionRate ?? fallback.completionRate,
      interceptionRate: cell.interceptionRate ?? fallback.interceptionRate,
      meanYac: cell.meanYac ?? fallback.meanYac
    };
  });
  // Throws that cannot fit in the field are not removed (the real mix already contains the field): the air yards are
  // capped at the end zone below, which is a throw to the back of the end zone.
  let candidates = mix.filter(b => !allowed || allowed.includes(b.air));
  if (candidates.length === 0) candidates = mix;
  // Air yards come from the real table for this distance and down (throws target the sticks); the call's depth, when given, is honoured by redrawing.
  const airTable = (down === 1 ? situation?.airFirst : down === 2 ? situation?.airSecond : down === 3 ? situation?.airThird : situation?.airFourth ?? situation?.airThird) ?? null;
  let bucket = rng.weighted(candidates.map(b => ({ item: b, weight: b.n })));
  let airYards: number;
  if (airTable) {
    let drawn = Math.round(sampleShifted(airTable, rng, 0));
    // The tables are free field throws; a throw cannot go past the back of the end zone (10 yards beyond the goal line), so redraw.
    for (let tries = 0; (drawn > toGo + 10 || (allowed && !allowed.includes(airYardsBucket(drawn)))) && tries < 12; tries++) drawn = Math.round(sampleShifted(airTable, rng, 0));
    airYards = Math.min(drawn, toGo + 10);
    bucket = mix.find(b => b.air === airYardsBucket(airYards)) ?? bucket;
  } else {
    airYards = Math.min(sampleAirYards(bucket.air, bucket.airMean, rng), toGo + 10);
  }
  const target = pickTarget(env);

  // Completion odds: the bucket's real rate, adjusted for the field zone (the field shrinks near the goal line) and the matchup.
  const zoneShift = zone?.completionRate != null ? logit(zone.completionRate) - logit(passing.completionRate) : 0;
  const compShift = tuning.effects.completionLogitPerPoint * edges.pass + zoneShift + conditions.passLogitShift;
  // Completion odds by depth for this distance and down group (3rd and long completes less often than 1st and 10).
  const downCell = downRates?.byAirYards.find(cell => cell.air === bucket.air);
  const pComplete = shiftProbability(downCell?.completionRate ?? bucket.completionRate ?? passing.completionRate, compShift);
  const intShift = tuning.effects.interceptionLogitPerPoint * edges.interception - conditions.passLogitShift * 0.5;
  const pIntercept = shiftProbability(downCell?.interceptionRate ?? bucket.interceptionRate ?? passing.interceptionRate, intShift);

  const roll = rng.next();
  if (roll < pIntercept) return { kind: 'interception', airYards, target };
  if (roll < pIntercept + pComplete) {
    // Yards after the catch: drawn from the real table for this depth (heavy tail included), moved by the passing edge.
    // Yards after the catch depend on the down too: first down throws have more room than throws at the sticks.
    const yacCell = overall.get(bucket.air);
    const yacTable = (down === 1 ? yacCell?.yacFirst : down === 2 ? yacCell?.yacSecond : down === 3 ? yacCell?.yacThird : yacCell?.yacFourth ?? yacCell?.yacThird)?.q ?? yacCell?.yac.q;
    const yac = yacTable ? sampleShifted(yacTable, rng, tuning.effects.yacLogitPerPoint * edges.pass) : bucket.meanYac ?? 4;
    const yards = Math.round(airYards + yac);
    const fumbleLost = rng.chance(fumbleGivenContact);
    return yards >= toGo
      ? { kind: 'completion', yards: toGo, airYards, target, touchdown: true, fumbleLost }
      : { kind: 'completion', yards, airYards, target, touchdown: false, fumbleLost };
  }
  return { kind: 'incompletion', airYards, target };
}

/** Exported so tests can confirm the bucket helper and the ETL labels agree. */
export const airBucketOf = airYardsBucket;

// ---------------------------------------------------------------------------
// Kicking
// ---------------------------------------------------------------------------

/** Field goal attempt from the line of scrimmage. The kick is 17 yards longer than the distance to the goal line. */
export function resolveFieldGoal(env: PlayEnv): { made: boolean; distance: number } {
  const distance = yardsToEndZone(env.ballOn) + 17;
  const shift = env.tuning.effects.fieldGoalLogitPerPoint * env.edges.kick + env.conditions.kickLogitShift;
  return { made: env.rng.chance(shiftProbability(fieldGoalMakeRate(env.cal, distance), shift)), distance };
}

export interface PuntResult { blocked: boolean; grossYards: number; touchback: boolean; returnYards: number; receivingBallOn: number }

/** A punt. `receivingBallOn` is where the other team starts, in yards from its own goal line. */
export function resolvePunt(env: PlayEnv): PuntResult {
  const { cal, rng } = env;
  const punt = cal.kicking.punt;
  if (rng.chance(punt.blockedRate)) {
    return { blocked: true, grossYards: 0, touchback: false, returnYards: 0, receivingBallOn: clamp(100 - env.ballOn, 1, 99) };
  }
  const grossYards = Math.round(sampleShifted(punt.grossYards.q!, rng, env.conditions.kickLogitShift));
  const landing = env.ballOn + grossYards;
  if (landing >= 100) return { blocked: false, grossYards, touchback: true, returnYards: 0, receivingBallOn: 20 };
  const returnYards = Math.max(0, Math.round(sampleShifted(punt.returnYards.q!, rng, 0)));
  return { blocked: false, grossYards, touchback: false, returnYards, receivingBallOn: clamp(100 - (landing - returnYards), 1, 99) };
}

/** After a missed field goal the other team takes over where the kick was taken (7 yards behind the line), at least at its 20. */
export const missedFieldGoalBallOn = (ballOn: number) => clamp(Math.max(20, 107 - ballOn), 1, 99);

/** Where the receiving team starts after a kickoff or free kick, in yards from its own goal line. */
export function kickoffStart(cal: SimCalibration, rng: Rng): number {
  return clamp(Math.round(sampleShifted(cal.kickoff.startYardLine.q!, rng, 0)), 1, 99);
}

export type Conversion = 'extraPoint' | 'twoPoint' | 'failed' | 'missed';

/** Try after a touchdown. The real share of two point tries applies to every touchdown (not situational yet). */
export function resolveConversion(cal: SimCalibration, rng: Rng): { points: number; result: Conversion } {
  const twoShare = cal.kicking.twoPoint.n / (cal.kicking.twoPoint.n + cal.kicking.extraPoint.n);
  if (rng.chance(twoShare)) return rng.chance(cal.kicking.twoPoint.successRate) ? { points: 2, result: 'twoPoint' } : { points: 0, result: 'failed' };
  return rng.chance(cal.kicking.extraPoint.makeRate) ? { points: 1, result: 'extraPoint' } : { points: 0, result: 'missed' };
}

// ---------------------------------------------------------------------------
// Penalties
// ---------------------------------------------------------------------------

export interface PenaltyResult { on: 'offense' | 'defense'; yards: number; automaticFirstDown: boolean }

/** Chance that a run or pass snap is nullified by an accepted penalty. */
/**
 * Chance that a run or pass snap is nullified by a penalty. The calibration plays per game exclude nullified snaps, so the
 * snap count the penalties were drawn from is plays plus penalties: rate = penalties / (penalties + plays).
 */
export const penaltyRate = (cal: SimCalibration) => {
  const penalties = cal.discipline.penaltiesPerGameBothTeams;
  return penalties / (penalties + 2 * cal.tempo.playsPerTeamGame);
};

export function resolvePenalty(cal: SimCalibration, rng: Rng): PenaltyResult {
  const on = rng.chance(cal.discipline.offenseShare) ? 'offense' : 'defense';
  const yards = Math.max(1, Math.round(sampleShifted(cal.discipline.yardsPerPenalty.q!, rng, 0)));
  return { on, yards, automaticFirstDown: on === 'defense' && rng.chance(cal.discipline.defensiveAutoFirstDownRate) };
}
