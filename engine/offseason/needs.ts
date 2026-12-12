/** Positional needs of a roster, and the league's starter quality by position. */
import { Player } from '../../types';
import { OFFSEASON_TUNING as T, Pos, POSITIONS } from './tuning';
import { posOf } from './util';

/** Mean overall of the top `starters` players at each position, across all given rosters (a league wide yardstick). */
export function leagueStarterMean(rosters: Player[][]): Record<Pos, number> {
  const out = {} as Record<Pos, number>;
  for (const pos of POSITIONS) {
    const values: number[] = [];
    for (const roster of rosters) {
      roster.filter(p => posOf(p) === pos && p.contract.yearsLeft > 0).sort((a, b) => b.overall - a.overall).slice(0, T.starters[pos]).forEach(p => values.push(p.overall));
    }
    out[pos] = values.length ? values.reduce((s, v) => s + v, 0) / values.length : 70;
  }
  return out;
}

/**
 * Need score per position for one roster: higher means sign or draft here first.
 *   3 per missing starter + 1 per missing depth slot + (league starter mean - own starter mean) / 4 when below average
 */
export function needScores(roster: Player[], leagueMean: Record<Pos, number>): Record<Pos, number> {
  const out = {} as Record<Pos, number>;
  for (const pos of POSITIONS) {
    const group = roster.filter(p => posOf(p) === pos && p.contract.yearsLeft > 0).sort((a, b) => b.overall - a.overall);
    const holes = Math.max(0, T.starters[pos] - group.length);
    const depth = Math.max(0, T.depthTarget[pos] - group.length);
    const top = group.slice(0, T.starters[pos]);
    const mean = top.length ? top.reduce((s, p) => s + p.overall, 0) / top.length : leagueMean[pos];
    out[pos] = 3 * holes + depth + Math.max(0, leagueMean[pos] - mean) / 4;
  }
  return out;
}

/** Percentile function of overall by position over the rostered league, with the whole league as a fallback. */
export function positionQuantiles(players: Player[]): (pos: Pos, percentile: number) => number {
  const sorted: Record<string, number[]> = {};
  const all: number[] = [];
  for (const p of players) {
    if (p.teamId === 'FA') continue;
    (sorted[p.position] ??= []).push(p.overall); all.push(p.overall);
  }
  all.sort((a, b) => a - b);
  for (const k of Object.keys(sorted)) sorted[k].sort((a, b) => a - b);
  return (pos, percentile) => {
    const list = sorted[pos] && sorted[pos].length >= 8 ? sorted[pos] : all.length ? all : [60, 70, 80];
    const i = Math.min(list.length - 1, Math.max(0, Math.round(percentile * (list.length - 1))));
    return list[i];
  };
}
