/**
 * Types, validation and lookups for data/snapshots/sim-calibration.json.
 * The file is built offline by scripts/etl/pbp_calibration.py from nflverse play by play data.
 * Pure functions only: no I/O, no randomness, so the sim stays deterministic and testable.
 */

export interface DistSummary { n: number; mean?: number | null; sd?: number | null; p10?: number | null; p25?: number | null; p50?: number | null; p75?: number | null; p90?: number | null }

/** Rates are null when the cell had fewer than `minCell` plays. Fall back to a coarser table. */
export interface SimCalibration {
  schemaVersion: 1;
  generatedAt: string;
  source: { library: string; libraryVersion: string; seasons: number[]; seasonType: string };
  sample: { games: number; plays: number };
  minCell: number;
  buckets: { dist: string[]; field: string[]; air: string[]; fieldGoal: string[] };
  tempo: { playsPerTeamGame: number; passRate: number };
  passRateByDownDistance: { down: number; dist: string; n: number; passRate: number | null }[];
  passing: {
    dropbacks: number; sackRate: number; scrambleRate: number; completionRate: number; interceptionRate: number; touchdownRate: number;
    airYards: DistSummary; yardsPerCompletion: DistSummary; sackYardsLost: DistSummary;
    byAirYards: { air: string; n: number; completionRate: number | null; interceptionRate: number | null; touchdownRate: number | null; meanYac: number | null }[];
  };
  rushing: {
    carries: number; yardsPerCarry: DistSummary; stuffRate: number; explosiveRate: number; fumbleLostRate: number;
    shortYardage: { n: number; conversionRate: number | null }; goalLine: { n: number; touchdownRate: number | null };
  };
  fourthDown: { dist: string; field: string; n: number; goRate: number | null; puntRate: number | null; fieldGoalRate: number | null; goConversionRate: number | null }[];
  fourthDownConversion: { dist: string; n: number; conversionRate: number | null }[];
  kicking: {
    fieldGoal: { dist: string; n: number; makeRate: number | null }[];
    extraPoint: { n: number; makeRate: number };
    twoPoint: { n: number; successRate: number };
    punt: { n: number; grossYards: DistSummary; blockedRate: number; touchbackRate: number };
  };
  discipline: { penaltiesPerGameBothTeams: number; yardsPerPenalty: DistSummary };
  turnovers: { interceptionsPerTeamGame: number; fumblesLostPerTeamGame: number };
  scoring: { games: number; pointsPerTeamGame: DistSummary; homeMargin: DistSummary; homeWinRate: number; overtimeRate: number };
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
  if (doc.schemaVersion !== 1) fail('schemaVersion');
  if (!Array.isArray(doc.source?.seasons) || doc.source.seasons.length === 0) fail('source.seasons');
  if (!isNum(doc.sample?.games) || doc.sample.games <= 0) fail('sample.games');
  for (const key of ['passRate']) if (!isRate(doc.tempo?.[key])) fail(`tempo.${key}`);
  for (const key of ['sackRate', 'scrambleRate', 'completionRate', 'interceptionRate', 'touchdownRate']) if (!isRate(doc.passing?.[key])) fail(`passing.${key}`);
  for (const key of ['stuffRate', 'explosiveRate', 'fumbleLostRate']) if (!isRate(doc.rushing?.[key])) fail(`rushing.${key}`);
  if (!isNum(doc.rushing?.yardsPerCarry?.mean)) fail('rushing.yardsPerCarry');
  if (!isNum(doc.passing?.yardsPerCompletion?.mean)) fail('passing.yardsPerCompletion');
  if (!isRate(doc.scoring?.homeWinRate)) fail('scoring.homeWinRate');
  for (const table of ['passRateByDownDistance', 'fourthDown', 'fourthDownConversion']) if (!Array.isArray(doc[table]) || doc[table].length === 0) fail(table);
  if (!Array.isArray(doc.kicking?.fieldGoal) || doc.kicking.fieldGoal.length === 0) fail('kicking.fieldGoal');
  for (const row of [...doc.passRateByDownDistance, ...doc.fourthDown, ...doc.fourthDownConversion, ...doc.kicking.fieldGoal, ...doc.passing.byAirYards ?? []]) {
    for (const [key, value] of Object.entries(row)) if (key.endsWith('Rate') && value !== null && !isRate(value)) fail(`rate ${key}`);
  }
  return doc as SimCalibration;
}

/** Bucket upper bounds must match the labels written by scripts/etl/pbp_calibration.py. */
export const distBucket = (yardsToGo: number): string =>
  yardsToGo <= 2 ? '1-2' : yardsToGo <= 4 ? '3-4' : yardsToGo <= 7 ? '5-7' : yardsToGo <= 10 ? '8-10' : '11+';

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
export function fourthDownGoRate(cal: SimCalibration, yardsToGo: number, yardsToEndZone: number): number | null {
  const cell = cal.fourthDown.find(c => c.dist === distBucket(yardsToGo) && c.field === fieldBucket(yardsToEndZone));
  return cell?.goRate ?? null;
}

/** Conversion probability of a 4th down attempt by distance. */
export function fourthDownConversionRate(cal: SimCalibration, yardsToGo: number): number | null {
  return cal.fourthDownConversion.find(c => c.dist === distBucket(yardsToGo))?.conversionRate ?? null;
}
