/**
 * Regular season schedule generator. It follows the NFL's formula, so every team plays 17 games and has one bye:
 *
 *   6  division games (home and away against each of the 3 rivals)
 *   4  against every team of one division of its own conference (rotates on a 3 year cycle)
 *   4  against every team of one division of the other conference (rotates on a 4 year cycle)
 *   2  against the same place finishers of the two remaining divisions of its own conference
 *   1  against the same place finisher of one more division of the other conference (the 17th game)
 *
 * Each team gets 8 or 9 home games. Week 18 is all division games. Byes fall in weeks 5 to 14. Opponents and
 * home sites are fixed by the year; only the week of each game is searched, with a seeded min conflicts search,
 * so the same year and the same prior standings always give the same schedule.
 *
 * Simplifications against the real league (technical debt): no primetime windows, no international games, no
 * rest or travel balancing, no limit on consecutive road games.
 */
import { createRng } from '../sim/rng';
import { GAMES_PER_TEAM, REGULAR_SEASON_WEEKS, SeasonGame, SeasonTeam } from './types';

const BYE_WEEK_COUNTS: [number, number][] = [[5, 2], [6, 4], [7, 4], [8, 4], [9, 4], [10, 4], [11, 4], [12, 2], [13, 2], [14, 2]];
const MAX_STEPS = 600_000;
const MAX_ATTEMPTS = 12;

interface Fixture { homeId: string; awayId: string; fixed?: number }

/** Divisions of a conference in a stable order (East, North, South, West), each with its teams ordered by rank. */
function divisionsOf(teams: SeasonTeam[], conference: 'AFC' | 'NFC', rank: Record<string, number>): string[][] {
  const names = [...new Set(teams.filter(t => t.division.startsWith(conference)).map(t => t.division))].sort();
  return names.map(name => teams.filter(t => t.division === name)
    .sort((a, b) => (rank[a.id] ?? 99) - (rank[b.id] ?? 99) || a.id.localeCompare(b.id)).map(t => t.id));
}

/**
 * Which games each team plays and where. `rank` is the team's finish in its division last season (1 is the winner);
 * it picks the same place opponents. Teams without a rank are ordered by id.
 */
export function buildFixtures(year: number, teams: SeasonTeam[], rank: Record<string, number> = {}): Fixture[] {
  const afc = divisionsOf(teams, 'AFC', rank);
  const nfc = divisionsOf(teams, 'NFC', rank);
  if (afc.length !== 4 || nfc.length !== 4 || [...afc, ...nfc].some(d => d.length !== 4)) throw new Error('Schedule needs 2 conferences of 4 divisions of 4 teams');
  const fixtures: Fixture[] = [];
  const add = (homeId: string, awayId: string) => fixtures.push({ homeId, awayId });
  const parity = Math.abs(year) % 2;

  for (const conf of [afc, nfc]) {
    // Division: everyone hosts everyone else once.
    for (const division of conf) for (const home of division) for (const away of division) if (home !== away) add(home, away);

    // Intra conference rotation: the 4 divisions pair up in one of 3 ways, a different way each year.
    const matchings: [number, number][][] = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];
    const matching = matchings[Math.abs(year) % 3];
    for (const [a, b] of matching) for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      // (i + j + year) even: team i of A hosts; otherwise team j of B hosts. Each team hosts 2 of its 4.
      if ((i + j + year) % 2 === 0) add(conf[a][i], conf[b][j]); else add(conf[b][j], conf[a][i]);
    }

    // Same place games against the two divisions that are neither the own one nor the rotation partner.
    // Division pairs that do not play each other in the rotation form a 4 cycle; orient it so each division
    // hosts one and visits one, which gives every team one home and one road same place game.
    const [[p0, p1], [q0, q1]] = matching;
    const cycle = [p0, q0, p1, q1];
    for (let k = 0; k < 4; k++) {
      const hostDivision = conf[cycle[(k + (parity ? 1 : 0)) % 4]];
      const visitDivision = conf[cycle[(k + (parity ? 0 : 1)) % 4]];
      for (let r = 0; r < 4; r++) add(hostDivision[r], visitDivision[r]);
    }
  }

  // Inter conference rotation: AFC division a plays NFC division (a + year) mod 4 in full.
  for (let a = 0; a < 4; a++) {
    const b = (((a + year) % 4) + 4) % 4;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      if ((i + j + year) % 2 === 0) add(afc[a][i], nfc[b][j]); else add(nfc[b][j], afc[a][i]);
    }
  }
  // The 17th game: same place finisher of the next NFC division in the rotation. The AFC hosts in even years.
  for (let a = 0; a < 4; a++) {
    const b = (((a + year + 1) % 4) + 4) % 4;
    for (let r = 0; r < 4; r++) if (parity === 0) add(afc[a][r], nfc[b][r]); else add(nfc[b][r], afc[a][r]);
  }

  // Week 18 is all division games: pair the divisions' teams and take one of their two meetings.
  const pairings: [number, number][][] = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];
  for (const division of [...afc, ...nfc]) {
    for (const [i, j] of pairings[Math.abs(year) % 3]) {
      const home = parity ? division[j] : division[i];
      const away = parity ? division[i] : division[j];
      const meeting = fixtures.find(f => f.fixed === undefined && f.homeId === home && f.awayId === away);
      if (meeting) meeting.fixed = REGULAR_SEASON_WEEKS;
    }
  }
  return fixtures;
}

/** Checks a schedule against the rules above. Returns the list of problems, empty when the schedule is sound. */
export function validateSchedule(games: SeasonGame[], teams: SeasonTeam[]): string[] {
  const problems: string[] = [];
  const regular = games.filter(g => g.kind === 'regular');
  const byTeam = new Map<string, SeasonGame[]>();
  for (const team of teams) byTeam.set(team.id, []);
  for (const game of regular) { byTeam.get(game.homeId)?.push(game); byTeam.get(game.awayId)?.push(game); }
  for (const [id, list] of byTeam) {
    if (list.length !== GAMES_PER_TEAM) problems.push(`${id} plays ${list.length} games`);
    const weeks = list.map(g => g.week);
    if (new Set(weeks).size !== weeks.length) problems.push(`${id} plays twice in one week`);
    const home = list.filter(g => g.homeId === id).length;
    if (home < 8 || home > 9) problems.push(`${id} has ${home} home games`);
    const bye = Array.from({ length: REGULAR_SEASON_WEEKS }, (_, i) => i + 1).filter(w => !weeks.includes(w));
    if (bye.length !== 1) problems.push(`${id} has ${bye.length} byes`);
    else if (bye[0] < 5 || bye[0] > 14) problems.push(`${id} has its bye in week ${bye[0]}`);
  }
  return problems;
}

/** Generates the regular season. Throws if no valid week assignment is found (it has not happened in testing). */
export function generateSchedule(year: number, teams: SeasonTeam[], rank: Record<string, number> = {}): SeasonGame[] {
  const fixtures = buildFixtures(year, teams, rank);
  let lastProblems: string[] = [];
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const weeks = assignWeeks(year, attempt, teams, fixtures);
    if (!weeks) continue;
    const games: SeasonGame[] = fixtures.map((f, i) => ({
      id: `${year}-w${weeks[i]}-${f.awayId}@${f.homeId}`, week: weeks[i], kind: 'regular' as const, homeId: f.homeId, awayId: f.awayId, played: false
    })).sort((a, b) => a.week - b.week || a.id.localeCompare(b.id));
    lastProblems = validateSchedule(games, teams);
    if (lastProblems.length === 0) return games;
  }
  throw new Error(`Could not build a valid ${year} schedule: ${lastProblems.slice(0, 3).join('; ') || 'no week assignment found'}`);
}

/** Seeded min conflicts search: give every free game a week so no team plays twice in a week or on its bye. */
function assignWeeks(year: number, attempt: number, teams: SeasonTeam[], fixtures: Fixture[]): number[] | null {
  const rng = createRng(`schedule/${year}/${attempt}`);
  const ids = teams.map(t => t.id);

  // Byes: shuffle the teams, hand them out over weeks 5 to 14 in even groups so every bye week has whole games.
  const order = [...ids];
  for (let i = order.length - 1; i > 0; i--) { const j = rng.int(0, i); [order[i], order[j]] = [order[j], order[i]]; }
  const bye = new Map<string, number>();
  let cursor = 0;
  for (const [week, count] of BYE_WEEK_COUNTS) for (let k = 0; k < count; k++) bye.set(order[cursor++], week);

  const usable = REGULAR_SEASON_WEEKS - 1; // weeks 1 to 17 are searched, week 18 is fixed
  const count = new Map<string, number[]>(ids.map(id => [id, new Array(REGULAR_SEASON_WEEKS + 1).fill(0)]));
  const weeks = fixtures.map(() => 0);
  const free: number[] = [];
  fixtures.forEach((f, i) => {
    if (f.fixed) { weeks[i] = f.fixed; count.get(f.homeId)![f.fixed]++; count.get(f.awayId)![f.fixed]++; } else free.push(i);
  });

  /** Clashes game i would have in `week`: other games of either team that week, plus a game on a bye. */
  const cost = (i: number, week: number) => {
    const f = fixtures[i];
    const own = weeks[i] === week ? 1 : 0;
    return (count.get(f.homeId)![week] - own) + (count.get(f.awayId)![week] - own)
      + (bye.get(f.homeId) === week ? 1 : 0) + (bye.get(f.awayId) === week ? 1 : 0);
  };
  const place = (i: number, week: number) => {
    const f = fixtures[i];
    if (weeks[i]) { count.get(f.homeId)![weeks[i]]--; count.get(f.awayId)![weeks[i]]--; }
    weeks[i] = week; count.get(f.homeId)![week]++; count.get(f.awayId)![week]++;
  };

  for (const i of free) place(i, rng.int(1, usable));
  const conflicted = () => free.filter(i => cost(i, weeks[i]) > 0);

  for (let step = 0; step < MAX_STEPS; step++) {
    if (step % 64 === 0 && conflicted().length === 0) return weeks;
    const i = free[rng.int(0, free.length - 1)];
    const here = cost(i, weeks[i]);
    if (here === 0) continue;
    let best = Infinity; let choices: number[] = [];
    for (let w = 1; w <= usable; w++) {
      if (w === weeks[i]) continue;
      const c = cost(i, w);
      if (c < best) { best = c; choices = [w]; } else if (c === best) choices.push(w);
    }
    // Small noise lets the search leave local minima.
    place(i, rng.chance(0.03) ? rng.int(1, usable) : choices[rng.int(0, choices.length - 1)]);
  }
  return conflicted().length === 0 ? weeks : null;
}
