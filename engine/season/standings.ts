/**
 * Standings and playoff seeding from the regular season games played so far.
 *
 * Tiebreakers, in order (a simplified version of the NFL's): head to head when exactly two teams are tied,
 * division record when all tied teams share a division, conference record, point differential, then a seeded
 * draw so the order is always total and repeatable. The NFL's strength of victory, strength of schedule and
 * common games steps are NOT modelled (technical debt): they matter only in rare multi team ties.
 */
import { createRng } from '../sim/rng';
import { SeasonGame, SeasonTeam, StandingsRow } from './types';

interface Tally { w: number; l: number; t: number }
const tally = (): Tally => ({ w: 0, l: 0, t: 0 });
const pctOf = (r: Tally) => { const g = r.w + r.l + r.t; return g === 0 ? 0 : (r.w + 0.5 * r.t) / g; };
const conferenceOf = (division: string): 'AFC' | 'NFC' => (division.startsWith('AFC') ? 'AFC' : 'NFC');

export function computeStandings(games: SeasonGame[], teams: SeasonTeam[], year: number): StandingsRow[] {
  const rows = new Map<string, StandingsRow>();
  const division = new Map<string, string>();
  for (const team of teams) {
    division.set(team.id, team.division);
    rows.set(team.id, {
      id: team.id, division: team.division, conference: conferenceOf(team.division), w: 0, l: 0, t: 0, pct: 0, pf: 0, pa: 0, diff: 0,
      divW: 0, divL: 0, divT: 0, confW: 0, confL: 0, confT: 0, streak: '-', divisionRank: 0
    });
  }
  /** h2h.get(a).get(b): a's record against b. */
  const h2h = new Map<string, Map<string, Tally>>();
  const meeting = (a: string, b: string) => {
    if (!h2h.has(a)) h2h.set(a, new Map());
    const m = h2h.get(a)!;
    if (!m.has(b)) m.set(b, tally());
    return m.get(b)!;
  };
  const results = new Map<string, ('W' | 'L' | 'T')[]>();

  const played = games.filter(g => g.kind === 'regular' && g.played && g.homeScore !== undefined && g.awayScore !== undefined)
    .sort((a, b) => a.week - b.week);
  for (const game of played) {
    const home = rows.get(game.homeId); const away = rows.get(game.awayId);
    if (!home || !away) continue;
    const homeScore = game.homeScore!; const awayScore = game.awayScore!;
    home.pf += homeScore; home.pa += awayScore; away.pf += awayScore; away.pa += homeScore;
    const apply = (self: StandingsRow, other: StandingsRow, outcome: 'W' | 'L' | 'T') => {
      const key = outcome === 'W' ? 'w' : outcome === 'L' ? 'l' : 't';
      self[key]++;
      const sameDivision = self.division === other.division;
      if (sameDivision) self[`div${outcome}` as 'divW' | 'divL' | 'divT']++;
      if (self.conference === other.conference) self[`conf${outcome}` as 'confW' | 'confL' | 'confT']++;
      meeting(self.id, other.id)[key]++;
      if (!results.has(self.id)) results.set(self.id, []);
      results.get(self.id)!.push(outcome);
    };
    const homeOutcome = homeScore > awayScore ? 'W' : homeScore < awayScore ? 'L' : 'T';
    apply(home, away, homeOutcome);
    apply(away, home, homeOutcome === 'W' ? 'L' : homeOutcome === 'L' ? 'W' : 'T');
  }
  for (const row of rows.values()) {
    row.pct = pctOf(row);
    row.diff = row.pf - row.pa;
    const list = results.get(row.id) ?? [];
    if (list.length) {
      const last = list[list.length - 1]; let n = 0;
      for (let i = list.length - 1; i >= 0 && list[i] === last; i--) n++;
      row.streak = `${last}${n}`;
    }
  }

  const divisionPct = (r: StandingsRow) => pctOf({ w: r.divW, l: r.divL, t: r.divT });
  const conferencePct = (r: StandingsRow) => pctOf({ w: r.confW, l: r.confL, t: r.confT });

  /** Splits a set of tied teams into ordered groups by one criterion, best first. */
  const split = (ids: string[], value: (r: StandingsRow) => number): string[][] => {
    const groups = new Map<number, string[]>();
    for (const id of ids) { const v = value(rows.get(id)!); (groups.get(v) ?? groups.set(v, []).get(v)!).push(id); }
    return [...groups.entries()].sort((a, b) => b[0] - a[0]).map(([, g]) => g);
  };

  /** Orders teams that are level on win percentage. */
  const resolve = (ids: string[]): string[] => {
    if (ids.length === 1) return ids;
    const steps: ((subset: string[]) => string[][] | null)[] = [
      subset => subset.length === 2 ? split(subset, r => pctOf(meeting(r.id, subset.find(x => x !== r.id)!))) : null,
      subset => new Set(subset.map(id => division.get(id))).size === 1 ? split(subset, divisionPct) : null,
      subset => split(subset, conferencePct),
      subset => split(subset, r => r.diff)
    ];
    for (const step of steps) {
      const groups = step(ids);
      if (!groups || groups.length === 1) continue;
      // Once the tie narrows, the remaining teams are re-resolved from the top (as the NFL does for two teams).
      return groups.flatMap(g => g.length === ids.length ? g : resolve(g));
    }
    const rng = createRng(`tiebreak/${year}/${[...ids].sort().join(',')}`);
    return [...ids].sort().map(id => ({ id, k: rng.next() })).sort((a, b) => a.k - b.k).map(x => x.id);
  };

  /** Full ordering of a set of teams: win percentage first, ties resolved above. */
  const order = (ids: string[]): string[] => split(ids, r => r.pct).flatMap(resolve);

  // Division ranks.
  const byDivision = new Map<string, string[]>();
  for (const id of rows.keys()) { const d = division.get(id)!; (byDivision.get(d) ?? byDivision.set(d, []).get(d)!).push(id); }
  const winners: Record<'AFC' | 'NFC', string[]> = { AFC: [], NFC: [] };
  for (const [name, ids] of byDivision) {
    const ordered = order(ids);
    ordered.forEach((id, i) => { rows.get(id)!.divisionRank = i + 1; });
    winners[conferenceOf(name)].push(ordered[0]);
  }
  // Seeds: 4 division winners, then 3 wild cards, per conference.
  for (const conf of ['AFC', 'NFC'] as const) {
    const seeded = order(winners[conf]);
    const rest = order([...rows.values()].filter(r => r.conference === conf && !seeded.includes(r.id)).map(r => r.id));
    [...seeded, ...rest.slice(0, 3)].forEach((id, i) => { rows.get(id)!.seed = i + 1; });
  }
  return [...rows.values()];
}

/** The seeded playoff field per conference, seed 1 first. */
export function playoffSeeds(rows: StandingsRow[]): { AFC: string[]; NFC: string[] } {
  const pick = (conf: 'AFC' | 'NFC') => rows.filter(r => r.conference === conf && r.seed !== undefined).sort((a, b) => a.seed! - b.seed!).map(r => r.id);
  return { AFC: pick('AFC'), NFC: pick('NFC') };
}

/** Record text such as 11-6 or 8-8-1 (a tie shows only when there is one). */
export const recordText = (r: { w: number; l: number; t: number }) => `${r.w}-${r.l}${r.t ? `-${r.t}` : ''}`;
