/**
 * Seeded match sim engine. Pure TypeScript with no I/O and no Math.random: it runs the same in the browser,
 * on the server and in tests. Build a SimContext with `createSimContext`, then call `simulateGame` for a full
 * game or `createGame` and `stepGame` to play one snap at a time with human calls.
 */
import { SimCalibration } from '../simCalibration';
import { SIM_TUNING, SimTuning, TeamUnits } from './tuning';
import { Conditions, NEUTRAL_CONDITIONS, SimContext, SimTeam } from './types';
import { constantUnits } from './units';

export { createGame, simulateGame, stepGame, emptyStats } from './game';
export type { GameResult, StepInput } from './game';
export { chooseCall, chooseTempo, passProbability } from './playCalling';
export { createRng } from './rng';
export type { Rng } from './rng';
export { SIM_TUNING } from './tuning';
export type { SimTuning, TeamUnits } from './tuning';
export { averageUnits, constantUnits, deriveTeamUnits, matchupEdges } from './units';
export * from './types';

/** Builds the read only context for a game. With no league average given, a flat 70 rated league is assumed. */
export function createSimContext(options: {
  cal: SimCalibration;
  home: SimTeam;
  away: SimTeam;
  leagueAverage?: TeamUnits;
  tuning?: SimTuning;
  conditions?: Partial<Conditions>;
}): SimContext {
  return {
    cal: options.cal,
    tuning: options.tuning ?? SIM_TUNING,
    home: options.home,
    away: options.away,
    leagueAverage: options.leagueAverage ?? constantUnits(70),
    conditions: { ...NEUTRAL_CONDITIONS, ...options.conditions }
  };
}
