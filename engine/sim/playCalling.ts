/**
 * CPU coach: tempo and play calls. Run and pass mix, 4th down decisions and game script all come from the
 * calibration tables; the late game rules (kneel, desperation, end of half field goal) are assumed values in
 * SIM_TUNING.cpu and listed as technical debt until the ETL measures them.
 */
import { fourthDownCell, fourthDownState, fieldBucket, neutralPassRate, SimCalibration } from '../simCalibration';
import { clamp, logit, Rng, sigmoid } from './rng';
import { GameState, PlayCall, SimContext, Tempo, TeamSide } from './types';

const other = (side: TeamSide): TeamSide => (side === 'home' ? 'away' : 'home');

/** Seconds left in the current half (overtime: seconds left in the period). */
export function halfSecondsRemaining(state: GameState): number {
  if (state.quarter === 1 || state.quarter === 3) return state.clock + 900;
  return state.clock;
}

/** Score margin from the possessing team's point of view. */
export const margin = (state: GameState) => state.score[state.possession] - state.score[other(state.possession)];

const scoreBucket = (diff: number) => (diff <= -9 ? 'trail_9plus' : diff <= -1 ? 'trail_1_8' : diff === 0 ? 'tied' : diff <= 8 ? 'lead_1_8' : 'lead_9plus');

function timeBucket(state: GameState): string {
  if (state.quarter !== 5 && halfSecondsRemaining(state) <= 120) return 'two_minute';
  if (state.quarter === 4 && state.clock <= 450) return 'q4_late';
  return 'standard';
}

/** n weighted mean pass rate across the whole script table: the baseline the neutral rate is already part of. */
function scriptBaseline(cal: SimCalibration): number {
  let weighted = 0, total = 0;
  for (const cell of cal.passRateByScript) if (cell.passRate !== null) { weighted += cell.passRate * cell.n; total += cell.n; }
  return total > 0 ? weighted / total : cal.tempo.passRate;
}

/**
 * Probability the offense passes on this snap: the neutral down and distance rate, moved by game script
 * (score margin and clock). The move is the log odds gap between the script cell and the overall baseline.
 */
export function passProbability(state: GameState, ctx: SimContext): number {
  const { cal, tuning } = ctx;
  const neutral = neutralPassRate(cal, state.down, state.distance);
  const cell = cal.passRateByScript.find(c => c.score === scoreBucket(margin(state)) && c.time === timeBucket(state));
  if (!cell || cell.passRate === null) return neutral;
  const shift = clamp(logit(cell.passRate) - logit(scriptBaseline(cal)), -tuning.cpu.maxScriptLogit, tuning.cpu.maxScriptLogit);
  return sigmoid(logit(neutral) + shift);
}

export function chooseTempo(state: GameState, ctx: SimContext): Tempo {
  const { cpu } = ctx.tuning;
  if (state.quarter === 5) return 'NORMAL';
  const diff = margin(state);
  const lateInHalf = state.quarter === 2 && state.clock <= cpu.twoMinuteSeconds;
  if (lateInHalf) return 'HURRY_UP';
  if (state.quarter === 4) {
    if (state.clock <= cpu.twoMinuteSeconds && diff <= 0) return 'HURRY_UP';
    if (diff < 0 && state.clock <= cpu.hurryUpQuarterFourSeconds) return 'HURRY_UP';
    if (diff > 0 && state.clock <= cpu.chewClockQuarterFourSeconds) return 'CHEW_CLOCK';
  }
  return 'NORMAL';
}

type FourthChoice = 'go' | 'punt' | 'fieldGoal';

function fourthDownChoice(state: GameState, ctx: SimContext, rng: Rng): FourthChoice {
  const { cal, tuning } = ctx;
  const cpu = tuning.cpu;
  const toEnd = 100 - state.ballOn;
  const fieldGoalYards = toEnd + 17;
  const canKick = fieldGoalYards <= cpu.maxFieldGoalYards;
  const deficit = -margin(state);

  // End of the half with a kickable field goal: take the points.
  if (state.quarter === 2 && state.clock <= 30 && canKick) return 'fieldGoal';

  // Late and trailing: go for it unless a field goal ties or wins.
  if (state.quarter >= 4 && deficit > 0 && state.clock <= cpu.desperationSeconds) {
    if (canKick && deficit <= 3) return 'fieldGoal';
    if (state.distance <= cpu.desperationMaxYardsToGo && toEnd <= 99) return 'go';
  }

  // Normal decision: draw from the real go, punt and field goal rates for this distance and zone.
  const cell = fourthDownCell(cal, state.distance, toEnd, fourthDownState(state.quarter, margin(state)));
  const go = cell?.goRate ?? null;
  if (cell && go !== null && cell.puntRate !== null && cell.fieldGoalRate !== null) {
    const roll = rng.next();
    if (roll < go) return 'go';
    if (roll < go + (cell.fieldGoalRate as number) && canKick) return 'fieldGoal';
    return canKick && toEnd <= 40 ? 'fieldGoal' : 'punt';
  }
  // Thin cell: simple rule.
  if (canKick) return 'fieldGoal';
  if (state.distance <= cpu.fourthDownFallback.goMaxYardsToGo && toEnd <= 100 - cpu.fourthDownFallback.goMinYardsToEndZone) return 'go';
  return 'punt';
}

/** What the CPU offense calls on this snap. Pass the per play fork of the game generator. */
export function chooseCall(state: GameState, ctx: SimContext, rng: Rng): PlayCall {
  const { cpu } = ctx.tuning;
  const leading = margin(state) > 0;

  if (state.quarter === 4 && leading && state.clock <= cpu.kneelSeconds && state.down <= 3) return { kind: 'kneel' };

  if (state.down === 4) {
    const choice = fourthDownChoice(state, ctx, rng.fork('fourth'));
    if (choice === 'punt') return { kind: 'punt' };
    if (choice === 'fieldGoal') return { kind: 'fieldGoal' };
  }
  return rng.fork('mix').chance(passProbability(state, ctx)) ? { kind: 'pass' } : { kind: 'run' };
}
