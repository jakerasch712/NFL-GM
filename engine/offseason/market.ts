/**
 * What players cost. A contract is a yearly salary (APY), a length and a signing bonus. Cap hit is
 * salary + bonus / length, the same formula the rest of the game uses (financeService.calculateCapHit).
 */
import { Contract, Player } from '../../types';
import { clamp } from '../sim/rng';
import { OFFSEASON_TUNING as T, Pos } from './tuning';
import { round2 } from './util';

/** The salary cap for a league year: it grows by a fixed rate from the reference year. */
export const capForYear = (referenceYear: number, year: number, referenceCap = T.referenceCap) =>
  round2(referenceCap * Math.pow(1 + T.capGrowth, year - referenceYear));

/**
 * Market value in yearly salary for a player, in millions.
 *   x      = clamp((overall - floor) / (99 - floor), 0, 1)       how far above replacement level
 *   apy    = minSalary + (maxApy[pos] - minSalary) * x^curve     convex: stars earn far more than starters
 *   scaled by the cap (a bigger cap pays more) and by an age discount (older players decline).
 */
export function marketApy(player: Pick<Player, 'overall' | 'age' | 'position'>, cap: number): number {
  const x = clamp((player.overall - T.marketFloorOverall) / (99 - T.marketFloorOverall), 0, 1);
  const base = T.minSalary + (T.maxApy[player.position as Pos] - T.minSalary) * Math.pow(x, T.marketCurve);
  const age = T.ageDiscount.find(a => player.age >= a.minAge)?.factor ?? 1;
  const scale = cap / T.referenceCap;
  return round2(Math.max(T.minSalary, base * age * scale));
}

/** Contract length a team offers, by age. */
export const yearsForAge = (age: number): number => T.yearsByAge.find(r => age <= r.maxAge)!.years;

/**
 * Builds a contract from a yearly salary and a length.
 *   totalValue = apy * years
 *   bonus      = bonusShare * totalValue (only for deals above the bonus threshold), prorated over the length
 *   salary     = (totalValue - bonus) / years        the cash paid each year on top of the bonus
 *   guaranteed = bonus + guaranteedShare * (totalValue - bonus)
 *   capHit     = salary + bonus / years
 *   deadCap    = bonus (the unamortized signing bonus if the player is cut on day one)
 */
export function buildContract(apy: number, years: number, startYear: number, bonusShare: number = T.bonusShare): Contract {
  const totalValue = round2(apy * years);
  const bonus = apy >= T.bonusMinApy ? round2(totalValue * bonusShare) : 0;
  const salary = round2((totalValue - bonus) / years);
  return {
    years, salary, bonus, guaranteed: round2(bonus + T.guaranteedShareOfRest * (totalValue - bonus)), yearsLeft: years, totalValue,
    capHit: round2(salary + bonus / years), deadCap: bonus, voidYears: 0, startYear, totalLength: years
  };
}

/**
 * Price a free agent asks. Falls each wave he stays unsigned (the market softens), down to a floor.
 * A re-signing player's morale moves the ask: happy players give a discount, unhappy ones charge more.
 */
export function askFor(player: Player, cap: number, wave = 0, resign = false): number {
  const decay = Math.max(T.askFloor, 1 - T.askDecayPerWave * wave);
  let mood = 1;
  if (resign) {
    if (player.morale >= T.moraleDiscount.happyAbove) mood = T.moraleDiscount.happyFactor;
    else if (player.morale < T.moraleDiscount.unhappyBelow) mood = T.moraleDiscount.unhappyFactor;
  }
  return round2(Math.max(T.minSalary, marketApy(player, cap) * decay * mood));
}

/** The offer a player accepts at his asking price: his ask, for the length his age calls for. */
export const offerFor = (player: Player, cap: number, year: number, wave = 0, resign = false, years = yearsForAge(player.age)): Contract =>
  buildContract(askFor(player, cap, wave, resign), years, year);

/** Rookie contract by overall pick number: a falling scale, bigger signing bonus in round 1. */
export function rookieContract(pick: number, round: number, year: number, cap: number): Contract {
  const apy = Math.max(T.minSalary, T.rookieTopApy * Math.pow(T.rookieDecayPerPick, pick - 1) * (cap / T.referenceCap));
  return buildContract(round2(apy), T.rookieYears, year, round === 1 ? T.rookieBonusShareFirstRound : T.rookieBonusShareLater);
}

export const undraftedContract = (year: number, cap: number): Contract =>
  buildContract(round2(T.undraftedApy * (cap / T.referenceCap)), T.undraftedYears, year, 0);

/** Value of a draft pick on the trade chart, pick 1 = 1000. */
export const pickValue = (pickNumber: number): number => Math.round(1000 * Math.pow(Math.max(1, pickNumber), -T.pickValueExponent));
