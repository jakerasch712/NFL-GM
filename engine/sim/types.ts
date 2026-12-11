import { SimCalibration } from '../simCalibration';
import { SimTuning, TeamUnits } from './tuning';

export type TeamSide = 'home' | 'away';
export type Tempo = 'NORMAL' | 'HURRY_UP' | 'CHEW_CLOCK';
export type PassDepth = 'short' | 'medium' | 'deep';
export type TargetPosition = 'WR' | 'TE' | 'RB';

/** What the offense calls. The CPU picks one with `chooseCall`; a human coach passes one in. */
export type PlayCall =
  | { kind: 'pass'; depth?: PassDepth }
  | { kind: 'run' }
  | { kind: 'punt' }
  | { kind: 'fieldGoal' }
  | { kind: 'kneel' };

export interface SimTeam {
  id: string;
  units: TeamUnits;
}

/** Weather and other conditions as log odds and multipliers. All zero or one means neutral. */
export interface Conditions {
  passLogitShift: number;
  rushLogitShift: number;
  kickLogitShift: number;
  fumbleMultiplier: number;
}

export const NEUTRAL_CONDITIONS: Conditions = { passLogitShift: 0, rushLogitShift: 0, kickLogitShift: 0, fumbleMultiplier: 1 };

/** Everything the sim reads but never changes. Build it once per game. */
export interface SimContext {
  cal: SimCalibration;
  tuning: SimTuning;
  home: SimTeam;
  away: SimTeam;
  /** League average units: a team at this level reproduces the calibration exactly. */
  leagueAverage: TeamUnits;
  conditions: Conditions;
}

/** Possession outcomes, named exactly like `drives.resultShare` in the calibration file. */
export type DriveResult = 'touchdown' | 'fieldGoal' | 'punt' | 'turnover' | 'turnoverOnDowns' | 'endOfHalf' | 'missedFieldGoal' | 'oppTouchdown' | 'safety';
export const DRIVE_RESULTS: DriveResult[] = ['touchdown', 'fieldGoal', 'punt', 'turnover', 'turnoverOnDowns', 'endOfHalf', 'missedFieldGoal', 'oppTouchdown', 'safety'];

export interface TeamStats {
  /** Run and pass snaps that counted (penalty nullified snaps are not plays), like the calibration. */
  plays: number;
  passAttempts: number;
  completions: number;
  passYards: number;
  sacks: number;
  sackYards: number;
  scrambles: number;
  scrambleYards: number;
  rushAttempts: number;
  rushYards: number;
  interceptions: number;
  fumblesLost: number;
  /** Index 1 to 4: snaps, net yards and first downs (or touchdowns) by down. Index 0 is unused. */
  downs: { plays: number; yards: number; conversions: number }[];
  penalties: number;
  penaltyYards: number;
  fieldGoalAttempts: number;
  fieldGoalsMade: number;
  extraPointAttempts: number;
  extraPointsMade: number;
  twoPointAttempts: number;
  twoPointsMade: number;
  punts: number;
  fourthDownAttempts: number;
  fourthDownConversions: number;
  touchdowns: number;
  drives: number;
  driveResults: Record<DriveResult, number>;
}

export interface GameState {
  /** Base seed. Every play draws from `${seed}/p${playNumber}`, so any play can be replayed from this state alone. */
  seed: string;
  /** Snaps resolved so far, including nullified ones. */
  playNumber: number;
  /** 1 to 4, then 5 for overtime. */
  quarter: number;
  /** Seconds left in the current quarter (overtime: in the period). */
  clock: number;
  possession: TeamSide;
  /** Yards from the possessing team's own goal line (1 to 99). */
  ballOn: number;
  down: number;
  /** Yards to the first down (or the goal line). */
  distance: number;
  score: Record<TeamSide, number>;
  timeouts: Record<TeamSide, number>;
  /** The team that received the opening kickoff. It kicks off the second half. */
  openingReceiver: TeamSide;
  /** Overtime bookkeeping: possessions finished and whether the first one ended in a touchdown. */
  overtime: { drivesEnded: number; firstDriveTouchdown: boolean };
  /** Plays in the current drive (for the drive result log). */
  drivePlays: number;
  stats: Record<TeamSide, TeamStats>;
  final: boolean;
}

export type PlayOutcome =
  | 'run' | 'scramble' | 'completion' | 'incompletion' | 'sack' | 'interception' | 'kneel'
  | 'punt' | 'fieldGoalMade' | 'fieldGoalMissed' | 'penalty';

/** What happened on one snap, for the play by play feed and for tests. */
export interface PlayEvent {
  playNumber: number;
  quarter: number;
  /** Seconds left in the quarter before the snap. */
  clockBefore: number;
  offense: TeamSide;
  down: number;
  distance: number;
  ballOn: number;
  call: PlayCall;
  outcome: PlayOutcome;
  yards: number;
  airYards?: number;
  target?: TargetPosition;
  secondsUsed: number;
  firstDown: boolean;
  /** Points scored on the snap including the conversion, and which side got them. */
  points?: { side: TeamSide; total: number; kind: 'touchdown' | 'fieldGoal' | 'safety'; conversion?: 'extraPoint' | 'twoPoint' | 'failed' | 'missed' };
  turnover?: 'interception' | 'fumble' | 'downs';
  defensiveTouchdown?: boolean;
  penalty?: { on: 'offense' | 'defense'; yards: number };
  driveResult?: DriveResult;
  description: string;
}
