/** Draft order from the final season, and the pick list (with trades carried over). */
import { DraftPick } from '../../types';
import { createRng } from '../sim/rng';
import { computeStandings } from '../season/standings';
import { winnerOf } from '../season/season';
import { SeasonState, SeasonTeam } from '../season/types';
import { pickValue } from './market';
import { OFFSEASON_TUNING as T } from './tuning';

/**
 * Team order for round 1, pick 1 first: the 18 teams that missed the playoffs by record (worst first), then the
 * playoff teams by how far they got (wild card losers, divisional losers, conference final losers, the Super Bowl
 * loser, the champion), each group worst record first. Ties fall to point differential, then a seeded draw.
 * The NFL breaks ties with strength of schedule; that is not modelled.
 */
export function draftOrder(season: SeasonState, teams: SeasonTeam[]): string[] {
  const rows = computeStandings(season.games, teams, season.year);
  const rng = createRng(`offseason/${season.year}/draftOrder`);
  const draw = new Map(teams.map(t => [t.id, rng.next()]));
  const weakFirst = (a: string, b: string) => {
    const ra = rows.find(r => r.id === a)!, rb = rows.find(r => r.id === b)!;
    return ra.pct - rb.pct || ra.diff - rb.diff || draw.get(a)! - draw.get(b)!;
  };
  const inPlayoffs = new Set([...(season.seeds?.AFC ?? []), ...(season.seeds?.NFC ?? [])]);
  // How far a playoff team got: the round of its loss, or 'champion'.
  const exit = (id: string): number => {
    if (season.champion === id) return 5;
    const loss = season.games.find(g => g.kind !== 'regular' && g.played && winnerOf(g) !== id && (g.homeId === id || g.awayId === id));
    return loss ? ({ wildcard: 1, divisional: 2, conference: 3, superbowl: 4 } as Record<string, number>)[loss.kind] : 0;
  };
  const missed = teams.map(t => t.id).filter(id => !inPlayoffs.has(id)).sort(weakFirst);
  const made = teams.map(t => t.id).filter(id => inPlayoffs.has(id)).sort((a, b) => exit(a) - exit(b) || weakFirst(a, b));
  return [...missed, ...made];
}

/**
 * The pick list for the draft of `draftYear`, with the next year's picks added at an estimated mid round slot.
 * Ownership of picks already traded (same year, round and original team) is kept; stale years are dropped.
 */
export function buildPicks(draftYear: number, order: string[], existing: DraftPick[]): DraftPick[] {
  const owner = new Map(existing.map(p => [`${p.year}-r${p.round}-${p.originalTeamId}`, p.currentTeamId]));
  const out: DraftPick[] = [];
  for (const year of [draftYear, draftYear + 1, draftYear + 2]) {
    for (let round = 1; round <= T.draftRounds; round++) {
      order.forEach((originalTeamId, slot) => {
        const key = `${year}-r${round}-${originalTeamId}`;
        // The current year's order is known; later years use the middle of the round.
        const pickNumber = (round - 1) * T.picksPerRound + (year === draftYear ? slot + 1 : Math.ceil(T.picksPerRound / 2));
        out.push({ id: key, round, pickNumber, originalTeamId, currentTeamId: owner.get(key) ?? originalTeamId, year, value: pickValue(pickNumber) });
      });
    }
  }
  return out;
}
