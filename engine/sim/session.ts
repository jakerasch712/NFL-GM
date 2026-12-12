/**
 * Glue between the interactive match screen and the engine. Everything here is pure: no React, no I/O, no Math.random.
 * The screen keeps the engine state and calls `stepGame`; this file translates play calls, weather, composure,
 * and events to and from the shapes the screen already uses.
 */
import { GameEvent, Play, Player, PlayerComposureLevel } from '../../types';
import { SimCalibration } from '../simCalibration';
import { createSimContext } from './index';
import { clamp } from './rng';
import { SIM_TUNING, SimTuning, TeamUnits } from './tuning';
import { Conditions, GameState, PassDepth, PlayCall, PlayEvent, SimContext, TeamSide } from './types';
import { averageUnits, deriveTeamUnits } from './units';

// ---------------------------------------------------------------------------
// Play calls
// ---------------------------------------------------------------------------

/** Pass concepts by name: how deep the engine throws. Names not listed fall back to the real depth mix. */
const PASS_DEPTH: Record<string, PassDepth> = {
  'Mesh Spot': 'short', 'HB Screen': 'short', 'PA Crossers': 'medium', 'Four Verticals': 'deep'
};

/** Maps a play from the play book to an engine call. */
export function playToCall(play: Pick<Play, 'name' | 'type'>): PlayCall {
  if (play.type === 'Run') return { kind: 'run' };
  if (play.type === 'Pass') return { kind: 'pass', depth: PASS_DEPTH[play.name] };
  return play.name === 'Punt' ? { kind: 'punt' } : { kind: 'fieldGoal' };
}

// ---------------------------------------------------------------------------
// Weather and composure
// ---------------------------------------------------------------------------

export interface WeatherLike { passModifier: number; rushModifier: number; fumbleRisk: number; kickingModifier: number; windSpeed: number }

/** Fumble risk of a clear day in the weather presets. A preset at this value leaves the calibrated fumble rate untouched. */
export const BASELINE_FUMBLE_RISK = 0.015;
/** Log odds per unit of (modifier - 1). Assumed: a 0.82 pass modifier (snow) moves completion odds by about -0.7 log odds. Tune with a backtest. */
export const WEATHER_LOGIT_PER_MODIFIER = 4;
/** Wind above this speed (mph) costs extra kicking accuracy. */
const WIND_FREE_MPH = 12;
const KICK_LOGIT_PER_MPH = 0.04;

/** Converts a weather preset into engine conditions. A clear day maps to neutral conditions. */
export function conditionsFromWeather(weather: WeatherLike): Conditions {
  const wind = Math.max(0, weather.windSpeed - WIND_FREE_MPH);
  return {
    passLogitShift: (weather.passModifier - 1) * WEATHER_LOGIT_PER_MODIFIER,
    rushLogitShift: (weather.rushModifier - 1) * WEATHER_LOGIT_PER_MODIFIER,
    kickLogitShift: (weather.kickingModifier - 1) * WEATHER_LOGIT_PER_MODIFIER - wind * KICK_LOGIT_PER_MPH,
    fumbleMultiplier: weather.fumbleRisk / BASELINE_FUMBLE_RISK
  };
}

/** Rating points a player's live composure adds or removes. Assumed values. */
export const COMPOSURE_RATING_POINTS: Record<PlayerComposureLevel, number> = { ON_FIRE: 6, HOT: 3, COMPOSED: 0, ICE_COLD: -4, RATTLED: -7 };

/** Coach perks and prep as rating points on the user's units. Assumed values: prep tiers mirror the old 4 and 8 percent bonuses. */
export interface CoachEdge { prepScore: number; redZonePerk: boolean; thirdDownPerk: boolean }

export function coachBonusPoints(edge: CoachEdge, situation: { ballOn: number; down: number; distance: number }): number {
  const prep = edge.prepScore >= 80 ? 4 : edge.prepScore >= 50 ? 2 : 0;
  const redZone = edge.redZonePerk && situation.ballOn >= 80 ? 5 : 0;
  const thirdDown = edge.thirdDownPerk && situation.down === 3 && situation.distance <= 6 ? 4 : 0;
  return prep + redZone + thirdDown;
}

/** Adds rating points to the units that composure and coaching touch. Returns a new object. */
export function adjustUnits(units: TeamUnits, adjustment: { qb?: number; rb?: number; offense?: number }): TeamUnits {
  const offense = adjustment.offense ?? 0;
  return {
    ...units,
    qb: units.qb + (adjustment.qb ?? 0) + offense,
    rb: units.rb + (adjustment.rb ?? 0) + offense,
    receivers: units.receivers + offense
  };
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

/** Unit ratings of every team in the league and their mean. `teamKey` normalises team codes (for example WSH and WAS). */
export function leagueUnits(players: Player[], teamKey: (teamId: string) => string): { byTeam: Map<string, TeamUnits>; average: TeamUnits } {
  const grouped = new Map<string, Player[]>();
  for (const player of players) {
    // Free agents and retired players are not on any team: they must not pull the league average.
    if (!player.teamId || player.teamId === 'FA') continue;
    const key = teamKey(player.teamId);
    if (!key) continue;
    const list = grouped.get(key);
    if (list) list.push(player); else grouped.set(key, [player]);
  }
  const byTeam = new Map<string, TeamUnits>();
  for (const [key, roster] of grouped) byTeam.set(key, deriveTeamUnits(roster, SIM_TUNING));
  return { byTeam, average: averageUnits([...byTeam.values()]) };
}

export function buildMatchContext(options: {
  cal: SimCalibration; homeId: string; awayId: string; homeUnits: TeamUnits; awayUnits: TeamUnits; leagueAverage: TeamUnits; weather: WeatherLike; tuning?: SimTuning;
}): SimContext {
  return createSimContext({
    cal: options.cal, home: { id: options.homeId, units: options.homeUnits }, away: { id: options.awayId, units: options.awayUnits },
    leagueAverage: options.leagueAverage, conditions: conditionsFromWeather(options.weather), tuning: options.tuning
  });
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/** The feed entry the screen shows. Possession changes (punt, missed field goal, turnovers) are typed Turnover as before. */
export function toGameEvent(event: PlayEvent): GameEvent {
  const turnedOver = event.outcome === 'punt' || event.outcome === 'fieldGoalMissed' || event.turnover !== undefined;
  const type: GameEvent['type'] = turnedOver ? 'Turnover'
    : event.outcome === 'fieldGoalMade' ? 'Special'
    : event.outcome === 'run' || event.outcome === 'scramble' ? 'Run' : 'Pass';
  return { description: event.description, yardage: event.yards, isScore: event.points !== undefined, type };
}

export interface SideStats {
  passYds: number; rushYds: number; passTds: number; rushTds: number; passAtt: number; passComp: number; rushAtt: number;
  intsThrown: number; fumblesLost: number; sacksAllowed: number; fgMade: number; fgAtt: number;
}
export const emptySideStats = (): SideStats => ({ passYds: 0, rushYds: 0, passTds: 0, rushTds: 0, passAtt: 0, passComp: 0, rushAtt: 0, intsThrown: 0, fumblesLost: 0, sacksAllowed: 0, fgMade: 0, fgAtt: 0 });

/** Adds one snap to the box score of the offense. Returns a new object. */
export function addEventToStats(stats: SideStats, event: PlayEvent): SideStats {
  const next = { ...stats };
  const touchdown = event.points?.kind === 'touchdown' && event.points.side === event.offense;
  switch (event.outcome) {
    case 'completion': next.passAtt++; next.passComp++; next.passYds += event.yards; if (touchdown) next.passTds++; break;
    case 'incompletion': next.passAtt++; break;
    case 'interception': next.passAtt++; next.intsThrown++; break;
    case 'sack': next.sacksAllowed++; next.passYds += event.yards; break;
    case 'scramble': next.rushAtt++; next.rushYds += event.yards; if (touchdown) next.rushTds++; break;
    case 'run': next.rushAtt++; next.rushYds += event.yards; if (touchdown) next.rushTds++; break;
    case 'fieldGoalMade': next.fgAtt++; next.fgMade++; break;
    case 'fieldGoalMissed': next.fgAtt++; break;
    default: break;
  }
  if (event.turnover === 'fumble') next.fumblesLost++;
  return next;
}

// ---------------------------------------------------------------------------
// Situations
// ---------------------------------------------------------------------------

/** A successful coach's challenge: the spot moves 6 yards and the offense gets a first down. */
export function awardChallenge(state: GameState): GameState {
  const ballOn = Math.min(99, state.ballOn + 6);
  return { ...state, ballOn, down: 1, distance: Math.min(10, 100 - ballOn) };
}

/** Standard normal CDF (Abramowitz and Stegun 7.1.26 on erf). */
const normalCdf = (z: number) => {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
};

/** NFL game margin standard deviation (points) and the value of holding the ball, both assumed round numbers. */
const MARGIN_SD = 13.5;
const POSSESSION_POINTS = 2.5;

/** Win probability (percent, 1 to 99) of one side: normal model on the lead, with the spread shrinking as time runs out. */
export function winProbability(state: GameState, side: TeamSide, quarterSeconds: number): number {
  const played = state.quarter >= 5 ? 4 : state.quarter - 1;
  const secondsLeft = state.quarter >= 5 ? state.clock : (4 - played - 1) * quarterSeconds + state.clock;
  const lead = (side === 'home' ? 1 : -1) * (state.score.home - state.score.away) + (state.possession === side ? POSSESSION_POINTS : -POSSESSION_POINTS);
  const sd = MARGIN_SD * Math.sqrt(Math.max(secondsLeft, 30) / (4 * quarterSeconds));
  return clamp(Math.round(normalCdf(lead / sd) * 100), 1, 99);
}
