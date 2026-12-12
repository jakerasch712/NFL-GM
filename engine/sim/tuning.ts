import { Position } from '../../types';

/**
 * Every sim number that is NOT measured from nflverse play by play lives here, named and commented.
 * The measured numbers (completion rates, yardage distributions, clock, penalties, kickoffs, drives) come from
 * data/snapshots/sim-calibration.json. Nothing in the play logic is a magic number.
 *
 * STATUS of each block:
 *  - "calibrated" would mean fitted to data. None of the blocks below are yet.
 *  - "assumed" blocks are reasonable starting values with no data behind them. They only matter when a team is
 *    stronger or weaker than the league average: two average teams reproduce the calibration exactly.
 *  - "tuned" blocks were set by running `npm run sim:backtest` and comparing with the calibration targets.
 */

/** A team's strength as nine unit ratings on the same 0 to 100 scale as Player.overall. */
export interface TeamUnits {
  qb: number;
  rb: number;
  receivers: number;
  passBlock: number;
  runBlock: number;
  passRush: number;
  runDefense: number;
  coverage: number;
  kicker: number;
}

export type UnitName = keyof TeamUnits;

/** Which roster positions feed a unit, in rank order, with the weight of each slot (weights sum to 1). */
export interface UnitSlot { position: Position; weights: number[] }

export interface SimTuning {
  // ----- Roster to unit mapping (assumed) -----
  /** Rating used for an empty slot, e.g. a team with no kicker. */
  missingRating: number;
  unitSlots: Record<UnitName, UnitSlot[]>;
  /** Weight of each slot group inside a unit. Groups are averaged by these weights. */
  unitGroupWeights: Record<UnitName, number[]>;

  // ----- Home field (tuned) -----
  /** Rating points added to every unit of the home team. Tuned (6000 game backtest) so the home margin matches scoring.homeMargin: 2 gave 1.4 points, 3 gives 2.3, the NFL value is 2.2. */
  homeFieldRatingBonus: number;

  // ----- How unit rating differences move calibrated probabilities (assumed) -----
  /** Weights inside the passing matchup. Offense weights and defense weights each sum to 1. */
  passOffense: { qb: number; receivers: number; passBlock: number };
  passDefense: { coverage: number; passRush: number };
  /** Weights inside the running matchup. */
  runOffense: { rb: number; runBlock: number };
  /** Log odds change per rating point of edge. 0.015 per point: a 10 point edge moves a 65% completion rate by about 3 points. */
  effects: {
    completionLogitPerPoint: number;
    interceptionLogitPerPoint: number;
    sackLogitPerPoint: number;
    /** Run yardage is drawn from the real quantile table; this moves the draw up or down the table on the log odds scale. */
    runQuantileLogitPerPoint: number;
    /** Moves the yards after the catch draw up the real table, on the log odds scale, per rating point of pass edge. */
    yacLogitPerPoint: number;
    fieldGoalLogitPerPoint: number;
  };
  /** Edge is capped so a mismatched pair of ratings cannot leave the plausible range. */
  maxEdgePoints: number;

  // ----- Clock -----
  // Snap to snap times for normal, hurry up and chew clock tempo come from the calibration (measured, timeouts included).
  /** Seconds a kneel down takes. */
  kneelSeconds: number;
  quarterSeconds: number;
  overtimeSeconds: number;

  // ----- CPU decisions (assumed, except where the calibration supplies the rate) -----
  cpu: {
    /** Seconds left in a half at which the CPU trailing or tied team switches to hurry up. */
    twoMinuteSeconds: number;
    /** Seconds left in the 4th quarter at which a trailing CPU team goes hurry up. */
    hurryUpQuarterFourSeconds: number;
    /** Seconds left in the 4th quarter at which a leading CPU team chews clock. */
    chewClockQuarterFourSeconds: number;
    /** Leading team kneels when it holds the ball with at most this many seconds left in the 4th quarter and the lead is safe. */
    kneelSeconds: number;
    /** Trailing in the 4th quarter with fewer seconds than this: go for it on 4th down inside this many yards to go. */
    desperationSeconds: number;
    desperationMaxYardsToGo: number;
    /** Longest field goal a team will try, in yards. */
    maxFieldGoalYards: number;
    /** Used when the calibration cell for a 4th down situation is too thin to publish a rate. */
    fourthDownFallback: { goMaxYardsToGo: number; goMinYardsToEndZone: number };
    /** Largest log odds the game script can move a pass rate. */
    maxScriptLogit: number;
  };

  // ----- Targets (assumed; replace with player stats target shares) -----
  targetShare: { WR: number; TE: number; RB: number };

  // ----- Safety valve -----
  /** Stop a game after this many snaps so a logic error can never loop forever. */
  maxSnapsPerGame: number;
}

export const SIM_TUNING: SimTuning = {
  missingRating: 50,
  unitSlots: {
    qb: [{ position: Position.QB, weights: [1] }],
    rb: [{ position: Position.RB, weights: [1] }],
    receivers: [{ position: Position.WR, weights: [0.4, 0.3, 0.3] }, { position: Position.TE, weights: [1] }],
    passBlock: [{ position: Position.OL, weights: [0.2, 0.2, 0.2, 0.2, 0.2] }],
    runBlock: [{ position: Position.OL, weights: [0.2, 0.2, 0.2, 0.2, 0.2] }],
    passRush: [{ position: Position.DL, weights: [0.3, 0.3, 0.2, 0.2] }, { position: Position.LB, weights: [0.5, 0.3, 0.2] }],
    runDefense: [{ position: Position.DL, weights: [0.3, 0.3, 0.2, 0.2] }, { position: Position.LB, weights: [0.4, 0.3, 0.3] }],
    coverage: [{ position: Position.CB, weights: [0.4, 0.3, 0.3] }, { position: Position.S, weights: [0.5, 0.5] }, { position: Position.LB, weights: [0.5, 0.3, 0.2] }],
    kicker: [{ position: Position.K, weights: [1] }]
  },
  unitGroupWeights: {
    qb: [1], rb: [1], receivers: [0.75, 0.25], passBlock: [1], runBlock: [1],
    passRush: [0.7, 0.3], runDefense: [0.6, 0.4], coverage: [0.45, 0.4, 0.15], kicker: [1]
  },

  homeFieldRatingBonus: 3,

  passOffense: { qb: 0.5, receivers: 0.3, passBlock: 0.2 },
  passDefense: { coverage: 0.55, passRush: 0.45 },
  runOffense: { rb: 0.4, runBlock: 0.6 },
  effects: {
    completionLogitPerPoint: 0.015,
    interceptionLogitPerPoint: 0.012,
    sackLogitPerPoint: 0.015,
    runQuantileLogitPerPoint: 0.012,
    yacLogitPerPoint: 0.006,
    fieldGoalLogitPerPoint: 0.04
  },
  maxEdgePoints: 30,

  kneelSeconds: 40,
  quarterSeconds: 900,
  overtimeSeconds: 600,

  cpu: {
    twoMinuteSeconds: 120,
    hurryUpQuarterFourSeconds: 300,
    chewClockQuarterFourSeconds: 420,
    kneelSeconds: 120,
    desperationSeconds: 300,
    desperationMaxYardsToGo: 8,
    maxFieldGoalYards: 66,
    fourthDownFallback: { goMaxYardsToGo: 1, goMinYardsToEndZone: 40 },
    maxScriptLogit: 1.5
  },

  targetShare: { WR: 0.62, TE: 0.2, RB: 0.18 },

  maxSnapsPerGame: 400
};
