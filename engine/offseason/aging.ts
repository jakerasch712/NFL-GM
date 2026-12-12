/** Yearly aging, development and retirement. Seeded per player, so the same league and year give the same result. */
import { Player } from '../../types';
import { clamp, createRng } from '../sim/rng';
import { OFFSEASON_TUNING as T, Pos } from './tuning';
import { gaussian, posOf } from './util';
import { RetiredRecord } from './types';

const curve = (age: number) => T.ageCurve.find(r => age <= r.maxAge)!.delta;

/**
 * Expected change in overall for a player entering `newAge`, before noise.
 * Quarterbacks and kickers follow the curve three years later (they last longer).
 * Growth is multiplied by the dev trait and damped near the top of the scale (stars have less room to grow);
 * decline is multiplied by a trait based resistance.
 */
export function expectedChange(player: Pick<Player, 'overall' | 'developmentTrait' | 'position'>, newAge: number): number {
  const slow = T.slowAgingPositions.includes(player.position as Pos);
  const base = curve(slow ? newAge - T.slowAgingYears : newAge);
  if (base >= 0) {
    const damping = clamp((T.growthDampingFrom + T.growthDampingSpan - player.overall) / T.growthDampingSpan, 0, 1);
    return base * (T.growthByTrait[player.developmentTrait] ?? 1) * damping;
  }
  return base * (T.declineByTrait[player.developmentTrait] ?? 1);
}

const SEASON_COUNTERS = ['gamesPlayed', 'yards', 'touchdowns', 'completions', 'attempts', 'interceptions', 'receptions', 'tackles', 'sacks', 'forcedFumbles'] as const;

/** Moves the season totals into the career totals and clears them for the new season. */
export function rollStats(stats: Player['stats']): Player['stats'] {
  return {
    ...stats,
    careerYards: (stats.careerYards ?? 0) + (stats.yards ?? 0),
    careerTouchdowns: (stats.careerTouchdowns ?? 0) + (stats.touchdowns ?? 0),
    careerSacks: (stats.careerSacks ?? 0) + (stats.sacks ?? 0),
    ...Object.fromEntries(SEASON_COUNTERS.map(k => [k, 0]))
  } as Player['stats'];
}

/** One year older: age, overall, scheme fit, attributes and season stats. */
export function progressPlayer(player: Player, year: number): Player {
  const rng = createRng(`offseason/${year}/progress/${player.id}`);
  const age = player.age + 1;
  const change = Math.round(expectedChange(player, age) + gaussian(rng) * T.progressionNoise);
  const overall = clamp(player.overall + change, T.minOverall, T.maxOverall);
  const applied = overall - player.overall;
  const next: Player = {
    ...player, age, overall, schemeOvr: clamp(player.schemeOvr + applied, T.minOverall, T.maxOverall), fatigue: 100,
    trendDirection: applied > 0 ? 'increasing' : applied < 0 ? 'decreasing' : 'stable', trendDelta: applied,
    stats: rollStats(player.stats)
  };
  if (player.attributes) {
    next.attributes = Object.fromEntries(Object.entries(player.attributes).map(([k, v]) => [k, typeof v === 'number' ? clamp(v + applied, 30, 99) : v])) as Player['attributes'];
  }
  return next;
}

/**
 * Chance the player retires after this season, before the draw.
 *   base by age (0 below 32, rising to 95 percent at 39), quarterbacks and kickers use an age three years younger,
 *   multiplied down for elite players (they play on) and up for weak ones (they are pushed out).
 */
export function retirementChance(player: Pick<Player, 'age' | 'overall' | 'position'>): number {
  const slow = T.slowAgingPositions.includes(player.position as Pos);
  const age = slow ? player.age - T.slowAgingYears : player.age;
  let p = T.retirement.find(r => age <= r.maxAge)!.p;
  if (player.overall >= T.retirementEliteOverall) p *= T.retirementEliteFactor;
  else if (player.overall < T.retirementWeakOverall) p *= T.retirementWeakFactor;
  return clamp(p, 0, 1);
}

export function retires(player: Player, year: number): boolean {
  const p = retirementChance(player);
  return p > 0 && createRng(`offseason/${year}/retire/${player.id}`).chance(p);
}

/** Slim record kept after a player leaves. Hall of fame eligibility: a very high peak or a long, productive career. */
export function retiredRecord(player: Player, year: number): RetiredRecord {
  const career = (player.stats.careerYards ?? 0) + (player.stats.yards ?? 0);
  return {
    id: player.id, name: player.name, position: player.position, age: player.age, overall: player.overall, teamId: player.teamId, year,
    hallOfFameEligible: player.overall >= 90 || (player.stats.careerProBowls ?? 0) >= 5 || career >= 12000
  };
}

export { posOf };
