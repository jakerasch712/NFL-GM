/**
 * The season loop at franchise level: what Advance Week does to the league, in one pure function. The screen
 * passes the current state in and stores what comes back. No business rules live in the UI.
 */
import { LastGameResult, LeaguePhase, LeagueState, Player } from '../../types';
import { SimCalibration } from '../simCalibration';
import { leagueUnits } from '../sim/session';
import { advanceWeek, createSeason, divisionRanks, gameFor, summarizeSeason } from './season';
import { SimLeague } from './simulate';
import { computeStandings, recordText } from './standings';
import { normalizeTeamCode } from './teamCodes';
import { FINAL_WEEK, SeasonGame, SeasonState, SeasonSummary, SeasonTeam } from './types';

/** Unit ratings of all 32 rosters, ready for the season simulation. */
export function buildSimLeague(players: Player[], cal: SimCalibration): SimLeague {
  const { byTeam, average } = leagueUnits(players, normalizeTeamCode);
  return { cal, byTeam, average };
}

export const seasonTeams = (teams: Record<string, any>): SeasonTeam[] =>
  Object.values(teams).map((t: any) => ({ id: t.id as string, division: t.division as string }));

/**
 * Writes each team's win loss record from the season. Returns the same object when nothing changes, so a React
 * state setter does not rerender for nothing.
 */
export function applyRecords(teams: Record<string, any>, season: SeasonState): Record<string, any> {
  const rows = computeStandings(season.games, seasonTeams(teams), season.year);
  let changed = false;
  const next: Record<string, any> = {};
  for (const [id, team] of Object.entries(teams)) {
    const row = rows.find(r => r.id === id);
    const record = row ? `${row.w}-${row.l}-${row.t}` : team.record;
    if (record !== team.record) changed = true;
    next[id] = record === team.record ? team : { ...team, record };
  }
  return changed ? next : teams;
}

export interface AdvanceInput {
  season: SeasonState;
  teams: Record<string, any>;
  leagueState: LeagueState;
  seasonHistory: SeasonSummary[];
  selectedTeamId: string;
  league: SimLeague;
}
export interface AdvanceOutput {
  season: SeasonState;
  leagueState: LeagueState;
  seasonHistory: SeasonSummary[];
  /** Set when the player's own game was simulated by this advance (they did not coach it). */
  userResult: LastGameResult | null;
  /** The player's opponent in the new week, or null on a bye or once eliminated. */
  nextOpponentId: string | null;
  simulated: SeasonGame[];
}

const phaseFor = (season: SeasonState, week: number): LeaguePhase =>
  season.status === 'regular' ? LeaguePhase.REGULAR_SEASON : week >= FINAL_WEEK ? LeaguePhase.SUPER_BOWL : LeaguePhase.PLAYOFFS;

export function advanceFranchise(input: AdvanceInput): AdvanceOutput {
  const { season, teams, leagueState, selectedTeamId, league } = input;
  const result = advanceWeek(season, leagueState.week, league, seasonTeams(teams));
  const mine = result.simulated.filter(g => g.homeId === selectedTeamId || g.awayId === selectedTeamId).sort((a, b) => b.week - a.week)[0];

  let userResult: LastGameResult | null = null;
  if (mine) {
    const isHome = mine.homeId === selectedTeamId;
    const opponentId = isHome ? mine.awayId : mine.homeId;
    const opponent = teams[opponentId];
    const userScore = isHome ? mine.homeScore! : mine.awayScore!;
    const opponentScore = isHome ? mine.awayScore! : mine.homeScore!;
    const name = opponent ? `${opponent.city} ${opponent.name}` : opponentId;
    userResult = {
      week: mine.week, opponentId, opponentName: name, userScore, opponentScore, userWon: userScore > opponentScore, isHome,
      gameNarrative: `Your staff simulated week ${mine.week}: ${userScore > opponentScore ? 'won' : userScore < opponentScore ? 'lost' : 'tied'} ${userScore}-${opponentScore} ${isHome ? 'against' : 'at'} ${name}.`,
      pressConferenceCompleted: true
    };
  }

  const justFinished = season.status !== 'complete' && result.season.status === 'complete';
  const history = justFinished
    ? [...input.seasonHistory, summarizeSeason(result.season, seasonTeams(teams), selectedTeamId)]
    : input.seasonHistory;
  const next = gameFor(result.season, selectedTeamId, result.nextWeek);
  return {
    season: result.season,
    leagueState: { ...leagueState, week: result.nextWeek, currentPhase: phaseFor(result.season, result.nextWeek) },
    seasonHistory: history,
    userResult,
    nextOpponentId: next && !next.played ? (next.homeId === selectedTeamId ? next.awayId : next.homeId) : null,
    simulated: result.simulated
  };
}

/** Rolls a finished season into the next one: new year, new schedule from the final standings, records back to zero. */
export function startNextSeason(season: SeasonState, teams: Record<string, any>, leagueState: LeagueState): { season: SeasonState; teams: Record<string, any>; leagueState: LeagueState } {
  if (season.status !== 'complete') throw new Error('The season is not over yet');
  const year = season.year + 1;
  const nextSeason = createSeason(year, seasonTeams(teams), divisionRanks(season, seasonTeams(teams)));
  return {
    season: nextSeason,
    teams: applyRecords(teams, nextSeason),
    leagueState: { ...leagueState, year, week: 1, currentPhase: LeaguePhase.REGULAR_SEASON }
  };
}

/** Text of the Advance button for the current stage. */
export function advanceLabel(season: SeasonState, week: number): string {
  if (season.status === 'complete') return `START ${season.year + 1} SEASON`;
  if (season.status === 'playoffs') return week >= FINAL_WEEK ? 'PLAY SUPER BOWL' : 'ADVANCE ROUND';
  return week >= 18 ? 'END REGULAR SEASON' : 'ADVANCE WEEK';
}

export { recordText };
