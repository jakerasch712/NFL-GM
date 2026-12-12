/** Team payroll against the cap: the top 51 cap hits plus dead money from released players. */
import { Contract, Player } from '../../types';
import { OFFSEASON_TUNING as T } from './tuning';
import { round2 } from './util';

/**
 * Cap used by a roster: sum of the highest `capCountedPlayers` cap hits, plus dead cap charged to the team.
 * A player whose contract has run out (yearsLeft 0) has no cap hit: he is waiting for a decision.
 */
export function capUsed(roster: Player[], deadCap = 0): number {
  const hits = roster.filter(p => p.contract.yearsLeft > 0).map(p => p.contract.capHit).sort((a, b) => b - a).slice(0, T.capCountedPlayers);
  return round2(hits.reduce((sum, h) => sum + h, 0) + deadCap);
}

export const capSpace = (roster: Player[], cap: number, deadCap = 0): number => round2(cap - capUsed(roster, deadCap));

/**
 * What it costs to cut a player, as dead cap this league year.
 *   proration = bonus / totalLength          the bonus is spread evenly over the contract
 *   dead cap  = proration * yearsLeft        all of the unamortized bonus accelerates into the current year
 *   savings   = capHit - dead cap            what the team gets back (negative when cutting costs more than keeping)
 */
export function releaseCost(contract: Contract): { deadCap: number; savings: number } {
  const proration = contract.totalLength > 0 ? contract.bonus / contract.totalLength : 0;
  const deadCap = round2(proration * Math.max(0, contract.yearsLeft));
  return { deadCap, savings: round2(contract.capHit - deadCap) };
}
