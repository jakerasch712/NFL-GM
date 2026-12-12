/**
 * Season model. Everything here is plain JSON so it saves, exports and migrates like the rest of the franchise.
 * Weeks 1 to 18 are the regular season (17 games and one bye per team), 19 to 22 are the four playoff rounds.
 */
export type GameKind = 'regular' | 'wildcard' | 'divisional' | 'conference' | 'superbowl';
export type SeasonStatus = 'regular' | 'playoffs' | 'complete';

export const REGULAR_SEASON_WEEKS = 18;
export const GAMES_PER_TEAM = 17;
/** Playoff round to the week it is played in. */
export const PLAYOFF_WEEK: Record<Exclude<GameKind, 'regular'>, number> = { wildcard: 19, divisional: 20, conference: 21, superbowl: 22 };
export const FINAL_WEEK = PLAYOFF_WEEK.superbowl;

export interface SeasonGame {
  id: string;
  week: number;
  kind: GameKind;
  homeId: string;
  awayId: string;
  /** True for the Super Bowl: no home field advantage. */
  neutral?: boolean;
  played: boolean;
  homeScore?: number;
  awayScore?: number;
  /** Who produced the score: the player's own coached game, or the engine playing both sides. */
  source?: 'coached' | 'simulated';
}

export interface SeasonState {
  year: number;
  status: SeasonStatus;
  games: SeasonGame[];
  /** Playoff seeds by conference, seed 1 first. Set when the regular season ends. */
  seeds?: { AFC: string[]; NFC: string[] };
  champion?: string;
}

export interface SeasonTeam { id: string; division: string }

/** One finished season, kept for the franchise history. */
export interface SeasonSummary {
  year: number;
  champion: string;
  userTeamId: string | null;
  userRecord: string;
  /** What happened to the user's team, in words for the history list. */
  userOutcome: string;
}

export interface StandingsRow {
  id: string;
  division: string;
  conference: 'AFC' | 'NFC';
  w: number; l: number; t: number;
  /** (wins + half a tie) / games, 0 with no games played. */
  pct: number;
  pf: number; pa: number; diff: number;
  divW: number; divL: number; divT: number;
  confW: number; confL: number; confT: number;
  /** Current streak such as W3 or L1. */
  streak: string;
  /** Rank inside the division, 1 is the leader. */
  divisionRank: number;
  /** Playoff seed 1 to 7 once the order is set, otherwise undefined. */
  seed?: number;
}
