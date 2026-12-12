import { Player } from '../../types';
import { clamp } from './rng';
import { SIM_TUNING, SimTuning, TeamUnits, UnitName } from './tuning';

const UNIT_NAMES: UnitName[] = ['qb', 'rb', 'receivers', 'passBlock', 'runBlock', 'passRush', 'runDefense', 'coverage', 'kicker'];

/** Every unit at one rating. Used for neutral test teams and as the fallback league average. */
export function constantUnits(rating: number): TeamUnits {
  return { qb: rating, rb: rating, receivers: rating, passBlock: rating, runBlock: rating, passRush: rating, runDefense: rating, coverage: rating, kicker: rating };
}

/**
 * Turns a roster into unit ratings. Each unit takes the best players at its positions, weighted by slot
 * (see SIM_TUNING.unitSlots). `available` lets the caller leave out injured players. Pure: same roster, same units.
 */
export function deriveTeamUnits(players: Player[], tuning: SimTuning = SIM_TUNING, available: (player: Player) => boolean = () => true): TeamUnits {
  const pool = players.filter(available);
  const ranked = (position: string) => pool.filter(p => p.position === position).map(p => p.overall).sort((a, b) => b - a);

  const units = {} as TeamUnits;
  for (const name of UNIT_NAMES) {
    const groupWeights = tuning.unitGroupWeights[name];
    let total = 0;
    tuning.unitSlots[name].forEach((slot, groupIndex) => {
      const ratings = ranked(slot.position);
      // Weighted average of the slots; an empty slot counts as missingRating.
      const group = slot.weights.reduce((sum, weight, rank) => sum + weight * (ratings[rank] ?? tuning.missingRating), 0);
      total += groupWeights[groupIndex] * group;
    });
    units[name] = total;
  }
  return units;
}

/** Mean of each unit across teams. Pass every team in the league to get the league average. */
export function averageUnits(teams: TeamUnits[]): TeamUnits {
  if (teams.length === 0) return constantUnits(SIM_TUNING.missingRating);
  const result = constantUnits(0);
  for (const name of UNIT_NAMES) result[name] = teams.reduce((sum, team) => sum + team[name], 0) / teams.length;
  return result;
}

/** Adds the home field bonus to every unit. */
export function withBonus(units: TeamUnits, bonus: number): TeamUnits {
  const result = { ...units };
  for (const name of UNIT_NAMES) result[name] += bonus;
  return result;
}

/** Rating point edges of one offense against one defense, relative to the league average. 0 means league average vs league average. */
export interface Edges {
  /** Passing: positive helps the offense complete passes and gain yards. */
  pass: number;
  /** Positive means the defense wins the line: more sacks. */
  sack: number;
  /** Positive means more interceptions. */
  interception: number;
  /** Running: positive helps the offense gain yards. */
  run: number;
  /** Kicker versus league average kicker. */
  kick: number;
}

export function matchupEdges(off: TeamUnits, def: TeamUnits, avg: TeamUnits, tuning: SimTuning = SIM_TUNING): Edges {
  const cap = (value: number) => clamp(value, -tuning.maxEdgePoints, tuning.maxEdgePoints);
  const po = tuning.passOffense;
  const pd = tuning.passDefense;
  const ro = tuning.runOffense;
  const passOff = po.qb * (off.qb - avg.qb) + po.receivers * (off.receivers - avg.receivers) + po.passBlock * (off.passBlock - avg.passBlock);
  const passDef = pd.coverage * (def.coverage - avg.coverage) + pd.passRush * (def.passRush - avg.passRush);
  const runOff = ro.rb * (off.rb - avg.rb) + ro.runBlock * (off.runBlock - avg.runBlock);
  return {
    pass: cap(passOff - passDef),
    sack: cap((def.passRush - avg.passRush) - (off.passBlock - avg.passBlock)),
    interception: cap((def.coverage - avg.coverage) - (off.qb - avg.qb)),
    run: cap(runOff - (def.runDefense - avg.runDefense)),
    kick: cap(off.kicker - avg.kicker)
  };
}
