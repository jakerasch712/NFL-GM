/**
 * Every assumed number of the offseason in one place. None of these come from data: they are modelling choices
 * chosen to keep a 32 team league stable over many seasons, and each can be replaced by a calibrated value later.
 * Money is in millions of dollars. Nothing outside this file may hard code a rate, a curve or a roster size.
 */
import { Position } from '../../types';

export type Pos = `${Position}`;
export const POSITIONS: Pos[] = ['QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'CB', 'S', 'K'];

export const OFFSEASON_TUNING = {
  /** Yearly growth of the salary cap. The league's cap has grown roughly 5 to 10 percent a year. */
  capGrowth: 0.06,
  /** Salary cap the market values below are scaled against (the 2027 cap of the game). */
  referenceCap: 255.4,
  /** Largest roster, and the least a team may field after the offseason. */
  rosterMax: 53,
  /** Players counted against the cap (the NFL's top 51 rule). */
  capCountedPlayers: 51,
  /** League minimum salary, millions. */
  minSalary: 0.8,

  /** Overall at which a player is worth the minimum, and the exponent of the value curve. */
  marketFloorOverall: 60,
  marketCurve: 1.6,
  /** Highest yearly salary at overall 99, by position (millions, at the reference cap). */
  maxApy: { QB: 55, RB: 14, WR: 32, TE: 17, OL: 26, DL: 30, LB: 20, CB: 22, S: 16, K: 5 } as Record<Pos, number>,
  /** Age factor on the market value: older players are paid less because they will decline. */
  ageDiscount: [
    { minAge: 34, factor: 0.55 },
    { minAge: 32, factor: 0.7 },
    { minAge: 30, factor: 0.85 }
  ],
  /** Share of a new contract paid as signing bonus (spread over the contract length), above the bonus threshold. */
  bonusShare: 0.35,
  bonusMinApy: 2,
  /** Share of the non bonus money that is guaranteed. */
  guaranteedShareOfRest: 0.25,
  /** Contract length by age. */
  yearsByAge: [{ maxAge: 26, years: 4 }, { maxAge: 29, years: 3 }, { maxAge: 31, years: 2 }, { maxAge: 99, years: 1 }],

  /** A free agent's asking price falls this much per free agency wave it stays unsigned, down to the floor. */
  /** Cap a CPU team keeps unspent (millions) so it can always sign minimum salary depth to reach the positional minimum. */
  cpuCapHeadroom: 3,
  /** A CPU team trades picks only when it receives at least this multiple of the value it gives. */
  pickTradeMargin: 1.1,
  askDecayPerWave: 0.08,
  askFloor: 0.6,
  faWaves: 5,
  /** Players a CPU team may sign in one wave. */
  signingsPerWave: 2,
  /** Morale effect on a re-sign ask: happy players discount, unhappy ones charge more. */
  moraleDiscount: { happyAbove: 80, happyFactor: 0.95, unhappyBelow: 40, unhappyFactor: 1.15 },

  /** Chance a CPU team re-signs an expiring player: starters and depth. Cap space is checked on top. */
  resignChanceStarter: 0.9,
  resignChanceDepth: 0.35,
  /** Players this old and this weak are never re-signed. */
  resignMinOverallAfter33: 70,

  /** Starters and depth chart size per position. */
  starters: { QB: 1, RB: 1, WR: 3, TE: 1, OL: 5, DL: 4, LB: 3, CB: 3, S: 2, K: 1 } as Record<Pos, number>,
  depthTarget: { QB: 3, RB: 4, WR: 6, TE: 3, OL: 9, DL: 9, LB: 6, CB: 6, S: 4, K: 1 } as Record<Pos, number>,
  /** Fewest players per position a team may carry; replacement level players are added when the pool has none. */
  depthMinimum: { QB: 2, RB: 2, WR: 4, TE: 2, OL: 7, DL: 6, LB: 4, CB: 4, S: 3, K: 1 } as Record<Pos, number>,

  /** Aging: expected change in overall at each age, before dev trait and noise. Quarterbacks and kickers age slower. */
  ageCurve: [
    { maxAge: 22, delta: 3.0 }, { maxAge: 23, delta: 2.5 }, { maxAge: 24, delta: 1.4 }, { maxAge: 25, delta: 0.6 },
    { maxAge: 26, delta: 0.1 }, { maxAge: 27, delta: -0.3 }, { maxAge: 28, delta: -0.6 }, { maxAge: 29, delta: -1.0 },
    { maxAge: 30, delta: -1.4 }, { maxAge: 31, delta: -2.0 }, { maxAge: 32, delta: -2.6 }, { maxAge: 33, delta: -3.2 }, { maxAge: 99, delta: -3.8 }
  ],
  slowAgingPositions: ['QB', 'K'] as Pos[],
  slowAgingYears: 3,
  /** Dev trait multiplies growth and resists decline. */
  growthByTrait: { Normal: 1, Star: 1.2, Superstar: 1.4, 'X-Factor': 1.6 } as Record<string, number>,
  declineByTrait: { Normal: 1, Star: 0.8, Superstar: 0.6, 'X-Factor': 0.4 } as Record<string, number>,
  /** Growth is damped for players already near the top: full growth below `from`, none at from + span. */
  growthDampingFrom: 85,
  growthDampingSpan: 12,
  /** Standard deviation of the yearly random change in overall. */
  progressionNoise: 2,
  minOverall: 40,
  maxOverall: 99,

  /** Retirement chance by age (before the position shift and quality factors). */
  retirement: [
    { maxAge: 31, p: 0 }, { maxAge: 32, p: 0.04 }, { maxAge: 33, p: 0.08 }, { maxAge: 34, p: 0.15 }, { maxAge: 35, p: 0.28 },
    { maxAge: 36, p: 0.42 }, { maxAge: 37, p: 0.6 }, { maxAge: 38, p: 0.75 }, { maxAge: 99, p: 0.95 }
  ],
  retirementEliteOverall: 85,
  retirementEliteFactor: 0.6,
  retirementWeakOverall: 65,
  retirementWeakFactor: 1.5,

  /** Draft. */
  draftRounds: 7,
  picksPerRound: 32,
  /** Prospects generated per class and share of the class that is good enough to be drafted. */
  classSize: 300,
  /** Position mix of a class (counts per 300). */
  classMix: { QB: 18, RB: 28, WR: 42, TE: 20, OL: 52, DL: 52, LB: 32, CB: 36, S: 20, K: 0 } as Record<Pos, number>,
  /** Kickers are added on top: a few per class, drafted late if at all. */
  classKickers: 5,
  /** Rookie overall is read from the league's own rating distribution: pick 1 sits at this percentile of the position. */
  /** Rookies enter below veterans at the same percentile: they grow into the prime years (about +8 by age 27), so the league mean stays level. */
  rookieDiscount: 6,
  rookiePercentileTop: 0.80,
  /** Percentile of the position at the last pick, and the decay across the pick range. */
  rookiePercentileLast: 0.15,
  /** Std dev of the scouting error: a prospect's displayed grade versus his true overall. */
  scoutingNoise: 4,
  /** Rookie salary scale: yearly salary of pick 1, the decay per pick and the floor (millions, at the reference cap). */
  rookieTopApy: 11.5,
  rookieDecayPerPick: 0.97,
  rookieYears: 4,
  rookieBonusShareFirstRound: 0.4,
  rookieBonusShareLater: 0.1,
  undraftedApy: 0.8,
  undraftedYears: 3,
  /** Value of a pick on the trade chart: 1000 * pick^-exponent. */
  pickValueExponent: 0.55,
  /** CPU drafting: need bonus on the grade, noise, and the round before which kickers are not taken. */
  cpuNeedBonus: 4,
  cpuOverstockPenalty: 3,
  cpuDraftNoise: 2,
  cpuKickerRound: 6
} as const;

export type OffseasonTuning = typeof OFFSEASON_TUNING;
