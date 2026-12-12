/**
 * Types, validation and lookups for data/snapshots/sim-calibration.json.
 * The file is built offline by scripts/etl/pbp_calibration.py from nflverse play by play data.
 * Pure functions only: no I/O, no randomness, so the sim stays deterministic and testable.
 */

/** `q` is the inverse CDF on a fixed probability grid: [[probability, value], ...] from 0 to 1. Sampled by `sampleQuantiles`. */
/** Seconds from one snap to the next, by what the play was. */
export interface SnapClock { run: DistSummary; scramble: DistSummary; passComplete: DistSummary; passIncomplete: DistSummary; sack: DistSummary }

export interface DistSummary { n: number; q?: [number, number][]; mean?: number | null; sd?: number | null; p10?: number | null; p25?: number | null; p50?: number | null; p75?: number | null; p90?: number | null }

/** Rates are null when the cell had fewer than `minCell` plays. Fall back to a coarser table. */
export interface SimCalibration {
  schemaVersion: 4;
  generatedAt: string;
  source: { library: string; libraryVersion: string; seasons: number[]; seasonType: string };
  sample: { games: number; plays: number };
  minCell: number;
  buckets: { dist: string[]; field: string[]; air: string[]; fieldGoal: string[] };
  tempo: { playsPerTeamGame: number; passRate: number };
  passRateByDownDistance: { down: number; dist: string; n: number; passRate: number | null }[];
  passing: {
    dropbacks: number; sackRate: number; scrambleRate: number; completionRate: number; interceptionRate: number; touchdownRate: number;
    fumbleLostRate: number; scrambleYards: DistSummary;
    /** Sack rate and the throw mix by distance to go bucket. A 3rd and 12 throw is not a 1st and 10 throw. */
    byDistance: { dist: string; n: number; sackRate: number | null; byDown: Record<'first' | 'second' | 'third' | 'fourth', { n: number; sackRate: number | null; completionRate: number | null; interceptionRate: number | null; byAirYards: { air: string; completionRate: number | null; interceptionRate: number | null }[] } | null>; airFirst: [number, number][] | null; airSecond: [number, number][] | null; airThird: [number, number][] | null; airFourth: [number, number][] | null; byAirYards: { air: string; n: number; completionRate: number | null; interceptionRate: number | null; meanYac: number | null }[] }[];
    byField: { field: string; n: number; sackRate: number | null; completionRate: number | null; interceptionRate: number | null }[];
    airYards: DistSummary; yardsPerCompletion: DistSummary; sackYardsLost: DistSummary;
    byAirYards: { air: string; n: number; airMean: number | null; completionRate: number | null; interceptionRate: number | null; touchdownRate: number | null; meanYac: number | null; yac: DistSummary; yacFirst: DistSummary; yacSecond: DistSummary; yacThird: DistSummary; yacFourth: DistSummary }[];
  };
  rushing: {
    carries: number; yardsPerCarry: DistSummary; byDistance: (DistSummary & { dist: string; qFirst: [number, number][] | null; qSecond: [number, number][] | null; qThird: [number, number][] | null; qFourth: [number, number][] | null })[]; stuffRate: number; explosiveRate: number; fumbleLostRate: number;
    shortYardage: { n: number; conversionRate: number | null }; goalLine: { n: number; touchdownRate: number | null };
  };
  fourthDown: { state: 'normal' | 'trailing' | 'leading'; dist: string; field: string; n: number; goRate: number | null; puntRate: number | null; fieldGoalRate: number | null; goConversionRate: number | null }[];
  fourthDownConversion: { dist: string; n: number; conversionRate: number | null }[];
  kicking: {
    fieldGoal: { dist: string; n: number; makeRate: number | null }[];
    extraPoint: { n: number; makeRate: number };
    twoPoint: { n: number; successRate: number };
    punt: { n: number; grossYards: DistSummary; returnYards: DistSummary; blockedRate: number; touchbackRate: number };
  };
  discipline: { offenseShare: number; defensiveAutoFirstDownRate: number; penaltiesPerGameBothTeams: number; yardsPerPenalty: DistSummary };
  /** Run and pass plays only. `fumblesLostPerTeamGame` also has special teams fumbles the sim does not model. */
  turnovers: { scrimmageFumblesLostPerTeamGame: number; interceptionsPerTeamGame: number; fumblesLostPerTeamGame: number };
  clock: {
    sameDrive: SnapClock;
    /** Two minute drills and trailing late: timeouts and out of bounds plays included. */
    sameDriveHurryUp: SnapClock;
    /** Leading late in the 4th quarter. */
    sameDriveChewClock: SnapClock;
    driveEnd: { score: DistSummary; other: DistSummary };
  };
  kickoff: { seasons: number[]; n: number; touchbackRate: number; startYardLine: DistSummary };
  passRateByScript: { score: string; time: string; n: number; passRate: number | null }[];
  /** Per down yards per play and conversion rate. Targets for the backtest, not inputs. */
  downs: { down: number; n: number; yardsPerPlay: number; conversionRate: number; passRate: number }[];
  /** Possession outcomes. Targets for the sim backtest, not inputs. */
  drives: { n: number; perTeamGame: number; playsPerDrive: number; resultShare: Record<string, number> };
  scoring: { games: number; pointsPerTeamGame: DistSummary; homeMargin: DistSummary; homeWinRate: number; overtimeRate: number };
}

/** A usable inverse CDF: at least 3 points, probabilities and values both non decreasing, ending at 1. */
function isQuantileTable(q: unknown): boolean {
  if (!Array.isArray(q) || q.length < 3) return false;
  let prevP = -1, prevV = -Infinity;
  for (const point of q) {
    if (!Array.isArray(point) || !isNum(point[0]) || !isNum(point[1]) || point[0] < prevP || point[1] < prevV) return false;
    [prevP, prevV] = point;
  }
  return q[0][0] === 0 && prevP === 1;
}

export class CalibrationError extends Error {}

const isRate = (value: unknown) => typeof value === 'number' && value >= 0 && value <= 1;
const isNum = (value: unknown) => typeof value === 'number' && Number.isFinite(value);

/**
 * Validates a parsed JSON document and returns it typed. Throws CalibrationError naming the first bad field,
 * so a broken or stale snapshot fails at load time instead of producing a silently wrong sim.
 */
export function parseSimCalibration(raw: unknown): SimCalibration {
  const doc = raw as any;
  const fail = (field: string): never => { throw new CalibrationError(`Invalid sim calibration: ${field}`); };
  if (!doc || typeof doc !== 'object') return fail('document');
  if (doc.schemaVersion !== 4) fail('schemaVersion');
  if (!Array.isArray(doc.source?.seasons) || doc.source.seasons.length === 0) fail('source.seasons');
  if (!isNum(doc.sample?.games) || doc.sample.games <= 0) fail('sample.games');
  for (const key of ['passRate']) if (!isRate(doc.tempo?.[key])) fail(`tempo.${key}`);
  for (const key of ['sackRate', 'scrambleRate', 'completionRate', 'interceptionRate', 'touchdownRate']) if (!isRate(doc.passing?.[key])) fail(`passing.${key}`);
  for (const key of ['stuffRate', 'explosiveRate', 'fumbleLostRate']) if (!isRate(doc.rushing?.[key])) fail(`rushing.${key}`);
  if (!isNum(doc.rushing?.yardsPerCarry?.mean)) fail('rushing.yardsPerCarry');
  if (!isNum(doc.passing?.yardsPerCompletion?.mean)) fail('passing.yardsPerCompletion');
  if (!isRate(doc.scoring?.homeWinRate)) fail('scoring.homeWinRate');
  for (const [name, dist] of [['passing.yardsPerCompletion', doc.passing?.yardsPerCompletion], ['rushing.yardsPerCarry', doc.rushing?.yardsPerCarry], ['passing.sackYardsLost', doc.passing?.sackYardsLost], ['passing.scrambleYards', doc.passing?.scrambleYards], ['kicking.punt.grossYards', doc.kicking?.punt?.grossYards], ['kicking.punt.returnYards', doc.kicking?.punt?.returnYards], ['discipline.yardsPerPenalty', doc.discipline?.yardsPerPenalty], ['kickoff.startYardLine', doc.kickoff?.startYardLine], ...['sameDrive', 'sameDriveHurryUp', 'sameDriveChewClock'].flatMap(group => Object.entries(doc.clock?.[group] ?? {}).map(([k, v]) => [`clock.${group}.${k}`, v])),
    ...(doc.passing?.byAirYards ?? []).map((row: any) => [`passing.byAirYards.${row.air}.yac`, row.yac]),
    ...(doc.rushing?.byDistance ?? []).map((row: any) => [`rushing.byDistance.${row.dist}`, row]), ...Object.entries(doc.clock?.driveEnd ?? {}).map(([k, v]) => [`clock.driveEnd.${k}`, v])] as [string, any][]) {
    if (!isQuantileTable(dist?.q)) fail(`${name}.q`);
  }
  if (!Array.isArray(doc.rushing?.byDistance) || doc.rushing.byDistance.length === 0) fail('rushing.byDistance');
  if (!Array.isArray(doc.passing?.byDistance) || doc.passing.byDistance.length === 0) fail('passing.byDistance');
  for (const table of ['passRateByDownDistance', 'fourthDown', 'fourthDownConversion', 'passRateByScript', 'downs']) if (!Array.isArray(doc[table]) || doc[table].length === 0) fail(table);
  if (!Array.isArray(doc.kicking?.fieldGoal) || doc.kicking.fieldGoal.length === 0) fail('kicking.fieldGoal');
  for (const row of [...doc.passRateByDownDistance, ...doc.fourthDown, ...doc.fourthDownConversion, ...doc.kicking.fieldGoal, ...doc.passing.byAirYards ?? []]) {
    for (const [key, value] of Object.entries(row)) if (key.endsWith('Rate') && value !== null && !isRate(value)) fail(`rate ${key}`);
  }
  return doc as SimCalibration;
}

/** Bucket upper bounds must match the labels written by scripts/etl/pbp_calibration.py. */
export const distBucket = (yardsToGo: number): string =>
  yardsToGo <= 1 ? '1' : yardsToGo <= 2 ? '2' : yardsToGo <= 4 ? '3-4' : yardsToGo <= 7 ? '5-7' : yardsToGo <= 10 ? '8-10' : '11+';

/** 4th down decision cells merge 1 and 2 yards to go: there are too few snaps per cell otherwise. */
export const fourthDownBucket = (yardsToGo: number): string => (yardsToGo <= 2 ? '1-2' : distBucket(yardsToGo));

/** Zone from yards to the opponent end zone (yardline_100). */
export const fieldBucket = (yardsToEndZone: number): string =>
  yardsToEndZone >= 60 ? 'own' : yardsToEndZone >= 40 ? 'mid' : yardsToEndZone >= 20 ? 'fg_range' : 'red_zone';

export const airYardsBucket = (airYards: number): string =>
  airYards < 0 ? 'behind_los' : airYards <= 4 ? '0-4' : airYards <= 9 ? '5-9' : airYards <= 14 ? '10-14' : airYards <= 19 ? '15-19' : '20+';

export const fieldGoalBucket = (kickDistance: number): string =>
  kickDistance < 30 ? '<30' : kickDistance < 40 ? '30-39' : kickDistance < 50 ? '40-49' : kickDistance < 55 ? '50-54' : '55+';

/**
 * Pass probability for a neutral game state. Uses the down and distance cell; when that cell had too
 * few plays the league wide pass rate is returned instead.
 */
export function neutralPassRate(cal: SimCalibration, down: number, yardsToGo: number): number {
  const cell = cal.passRateByDownDistance.find(c => c.down === down && c.dist === distBucket(yardsToGo));
  return cell?.passRate ?? cal.tempo.passRate;
}

/** Field goal make probability by kick distance (yards). */
export function fieldGoalMakeRate(cal: SimCalibration, kickDistance: number): number {
  const cell = cal.kicking.fieldGoal.find(c => c.dist === fieldGoalBucket(kickDistance));
  // A missing cell only happens for a bucket with no plays; use the longest known bucket as the floor.
  return cell?.makeRate ?? cal.kicking.fieldGoal[cal.kicking.fieldGoal.length - 1].makeRate ?? 0;
}

/** Probability that a team goes for it on 4th down, by distance and field zone. Null when the cell is too thin. */
export function fourthDownGoRate(cal: SimCalibration, yardsToGo: number, yardsToEndZone: number, scoreState: FourthDownState = 'normal'): number | null {
  return fourthDownCell(cal, yardsToGo, yardsToEndZone, scoreState)?.goRate ?? null;
}

export type FourthDownState = 'normal' | 'trailing' | 'leading';

/** Second half and a two score game changes what teams do on 4th down. `margin` is the offense's lead (negative when trailing). */
export const fourthDownState = (quarter: number, margin: number): FourthDownState =>
  quarter >= 3 && margin <= -9 ? 'trailing' : quarter >= 3 && margin >= 9 ? 'leading' : 'normal';

/** The 4th down cell for a game state. A thin cell falls back to the normal state. */
export function fourthDownCell(cal: SimCalibration, yardsToGo: number, yardsToEndZone: number, scoreState: FourthDownState) {
  const dist = fourthDownBucket(yardsToGo), field = fieldBucket(yardsToEndZone);
  const usable = (c: SimCalibration['fourthDown'][number]) => c.dist === dist && c.field === field && c.goRate !== null && c.puntRate !== null && c.fieldGoalRate !== null;
  return cal.fourthDown.find(c => c.state === scoreState && usable(c)) ?? cal.fourthDown.find(c => c.state === 'normal' && usable(c)) ?? null;
}

/** Conversion probability of a 4th down attempt by distance. */
export function fourthDownConversionRate(cal: SimCalibration, yardsToGo: number): number | null {
  return cal.fourthDownConversion.find(c => c.dist === distBucket(yardsToGo))?.conversionRate ?? null;
}

/**
 * Draws from an inverse CDF table: `u` in [0, 1) maps to a value by linear interpolation between grid points.
 * Reproduces the real distribution shape. Pass a shifted `u` to model a stronger or weaker unit.
 */
export function sampleQuantiles(q: [number, number][], u: number): number {
  if (u <= q[0][0]) return q[0][1];
  for (let i = 1; i < q.length; i++) {
    const [p1, v1] = q[i];
    if (u <= p1) {
      const [p0, v0] = q[i - 1];
      return p1 === p0 ? v1 : v0 + ((v1 - v0) * (u - p0)) / (p1 - p0);
    }
  }
  return q[q.length - 1][1];
}
