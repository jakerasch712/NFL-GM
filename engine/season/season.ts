/**
 * Season state machine: create a season, record the player's coached game, advance a week (every unplayed game
 * up to that week is simulated), run the playoffs and crown a champion. All functions are pure and return a new
 * SeasonState; the screen only calls them and shows the result.
 */
import { generateSchedule } from './schedule';
import { computeStandings, playoffSeeds, recordText } from './standings';
import { SimLeague, simulateFixture } from './simulate';
import { FINAL_WEEK, GameKind, PLAYOFF_WEEK, REGULAR_SEASON_WEEKS, SeasonGame, SeasonState, SeasonSummary, SeasonTeam } from './types';

/** A new season. `rank` is last season's finish inside each division (1 is the winner) and picks same place opponents. */
export function createSeason(year: number, teams: SeasonTeam[], rank: Record<string, number> = {}): SeasonState {
  return { year, status: 'regular', games: generateSchedule(year, teams, rank) };
}

export const winnerOf = (game: SeasonGame): string | null =>
  !game.played || game.homeScore === undefined || game.awayScore === undefined || game.homeScore === game.awayScore ? null
    : game.homeScore > game.awayScore ? game.homeId : game.awayId;

/** The game a team plays in a week, or undefined on a bye or when it is not in the playoff round. */
export const gameFor = (season: SeasonState, teamId: string, week: number): SeasonGame | undefined =>
  season.games.find(g => g.week === week && (g.homeId === teamId || g.awayId === teamId));

/**
 * Stores the score of a game the player coached. Does nothing when the game was already played, so calling it
 * twice (end of game screen, then press conference) is safe. Scores are given from the player's side.
 */
export function recordCoachedResult(season: SeasonState, teamId: string, week: number, teamScore: number, opponentScore: number): SeasonState {
  const game = gameFor(season, teamId, week);
  if (!game || game.played) return season;
  const isHome = game.homeId === teamId;
  const homeScore = isHome ? teamScore : opponentScore;
  const awayScore = isHome ? opponentScore : teamScore;
  return { ...season, games: season.games.map(g => g.id === game.id ? { ...g, played: true, homeScore, awayScore, source: 'coached' } : g) };
}

const gamesOfKind = (season: SeasonState, kind: GameKind) => season.games.filter(g => g.kind === kind);
const roundDone = (season: SeasonState, kind: GameKind) => { const g = gamesOfKind(season, kind); return g.length > 0 && g.every(x => x.played); };

const playoffGame = (year: number, kind: Exclude<GameKind, 'regular'>, homeId: string, awayId: string, neutral = false): SeasonGame => {
  const week = PLAYOFF_WEEK[kind];
  return { id: `${year}-w${week}-${awayId}@${homeId}`, week, kind, homeId, awayId, neutral: neutral || undefined, played: false };
};

/** Builds the round that follows `finished`. Teams are seeded 1 to 7 per conference; the better seed hosts. */
function nextRound(season: SeasonState, finished: GameKind): SeasonGame[] {
  const seeds = season.seeds!;
  const seedOf = (conf: 'AFC' | 'NFC', id: string) => seeds[conf].indexOf(id);
  const out: SeasonGame[] = [];
  for (const conf of ['AFC', 'NFC'] as const) {
    const inConf = (g: SeasonGame) => seeds[conf].includes(g.homeId);
    if (finished === 'regular') {
      const s = seeds[conf];
      for (const [h, a] of [[1, 6], [2, 5], [3, 4]]) out.push(playoffGame(season.year, 'wildcard', s[h], s[a]));
    } else if (finished === 'wildcard') {
      const alive = [seeds[conf][0], ...gamesOfKind(season, 'wildcard').filter(inConf).map(g => winnerOf(g)!)].sort((a, b) => seedOf(conf, a) - seedOf(conf, b));
      out.push(playoffGame(season.year, 'divisional', alive[0], alive[3]), playoffGame(season.year, 'divisional', alive[1], alive[2]));
    } else if (finished === 'divisional') {
      const alive = gamesOfKind(season, 'divisional').filter(inConf).map(g => winnerOf(g)!).sort((a, b) => seedOf(conf, a) - seedOf(conf, b));
      out.push(playoffGame(season.year, 'conference', alive[0], alive[1]));
    }
  }
  if (finished === 'conference') {
    const [afc] = gamesOfKind(season, 'conference').filter(g => seeds.AFC.includes(g.homeId)).map(g => winnerOf(g)!);
    const [nfc] = gamesOfKind(season, 'conference').filter(g => seeds.NFC.includes(g.homeId)).map(g => winnerOf(g)!);
    // The league picks the conference that is nominally home by year. The site is neutral, so it carries no bonus.
    out.push(season.year % 2 === 0 ? playoffGame(season.year, 'superbowl', afc, nfc, true) : playoffGame(season.year, 'superbowl', nfc, afc, true));
  }
  return out;
}

export interface AdvanceResult {
  season: SeasonState;
  /** The week the league is in after advancing. */
  nextWeek: number;
  /** Games simulated by this call, so the screen can show them. */
  simulated: SeasonGame[];
}

/**
 * Finishes `week`: every unplayed game up to and including it is simulated (this also catches up a save that
 * skipped weeks), then the playoff field or the next round is built when the stage is complete.
 */
export function advanceWeek(season: SeasonState, week: number, league: SimLeague, teams: SeasonTeam[]): AdvanceResult {
  if (season.status === 'complete') return { season, nextWeek: week, simulated: [] };
  const simulated: SeasonGame[] = [];
  let games = season.games.map(g => {
    if (g.played || g.week > week) return g;
    const score = simulateFixture(g, league, season.year);
    const done: SeasonGame = { ...g, played: true, ...score, source: 'simulated' };
    simulated.push(done);
    return done;
  });
  let next: SeasonState = { ...season, games };
  let nextWeek = Math.min(week + 1, FINAL_WEEK);

  if (next.status === 'regular') {
    const regularDone = next.games.filter(g => g.kind === 'regular').every(g => g.played);
    if (week >= REGULAR_SEASON_WEEKS && regularDone) {
      const seeds = playoffSeeds(computeStandings(next.games, teams, next.year));
      next = { ...next, status: 'playoffs', seeds };
      next = { ...next, games: [...next.games, ...nextRound(next, 'regular')] };
      nextWeek = PLAYOFF_WEEK.wildcard;
    } else if (week >= REGULAR_SEASON_WEEKS) {
      nextWeek = week; // regular season games are still outstanding: stay put (cannot happen after catch up)
    }
  } else if (next.status === 'playoffs') {
    const order: Exclude<GameKind, 'regular'>[] = ['wildcard', 'divisional', 'conference', 'superbowl'];
    for (const kind of order) {
      if (week < PLAYOFF_WEEK[kind] || !roundDone(next, kind)) continue;
      if (kind === 'superbowl') {
        const final = gamesOfKind(next, 'superbowl')[0];
        next = { ...next, status: 'complete', champion: winnerOf(final)! };
        nextWeek = FINAL_WEEK;
      } else if (gamesOfKind(next, order[order.indexOf(kind) + 1]).length === 0) {
        next = { ...next, games: [...next.games, ...nextRound(next, kind)] };
      }
    }
  }
  return { season: next, nextWeek, simulated };
}

/** How the team's season ended, in words. Valid once the playoffs started. */
export function seasonOutcome(season: SeasonState, teamId: string): string {
  if (!season.seeds) return 'Season in progress';
  if (season.champion === teamId) return 'Won the Super Bowl';
  const inField = season.seeds.AFC.includes(teamId) || season.seeds.NFC.includes(teamId);
  if (!inField) return 'Missed the playoffs';
  const lost = season.games.filter(g => g.kind !== 'regular' && g.played && winnerOf(g) !== teamId && (g.homeId === teamId || g.awayId === teamId))[0];
  if (!lost) return 'Playoffs in progress';
  const label: Record<string, string> = { wildcard: 'wild card round', divisional: 'divisional round', conference: 'conference final', superbowl: 'Super Bowl' };
  return `Lost in the ${label[lost.kind]}`;
}

export function summarizeSeason(season: SeasonState, teams: SeasonTeam[], userTeamId: string | null): SeasonSummary {
  const rows = computeStandings(season.games, teams, season.year);
  const mine = userTeamId ? rows.find(r => r.id === userTeamId) : undefined;
  return {
    year: season.year, champion: season.champion ?? '', userTeamId, userRecord: mine ? recordText(mine) : '-',
    userOutcome: userTeamId ? seasonOutcome(season, userTeamId) : '-'
  };
}

/** Last season's division finish per team, used to pick the next season's same place opponents. */
export function divisionRanks(season: SeasonState, teams: SeasonTeam[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of computeStandings(season.games, teams, season.year)) out[row.id] = row.divisionRank;
  return out;
}
