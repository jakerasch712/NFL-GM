/** Transactions outside the offseason stage machine: pick trades and in season free agent signings. */
import { DraftPick, Player } from '../../types';
import { capSpace } from './cap';
import { askFor, offerFor, yearsForAge } from './market';
import { OFFSEASON_TUNING as T } from './tuning';
import { FREE_AGENT, OffseasonError } from './util';

const need = (cond: boolean, message: string) => { if (!cond) throw new OffseasonError(message); };

/**
 * Trades draft picks with a CPU team. The CPU accepts when what it receives is worth at least `pickTradeMargin`
 * times what it gives, on the pick value chart (pick 1 = 1000):
 *   accept  =  sum(value of picks the CPU receives)  >=  margin * sum(value of picks the CPU gives)
 * `lockedIds` are picks already used (made in the draft) and cannot move.
 */
export function tradePicks(picks: DraftPick[], userTeamId: string, otherTeamId: string, give: string[], get: string[], lockedIds: ReadonlySet<string> = new Set()): DraftPick[] {
  need(otherTeamId !== userTeamId, 'Pick a team to trade with');
  need(give.length + get.length > 0, 'Choose at least one pick');
  const byId = new Map(picks.map(p => [p.id, p]));
  for (const id of give) { const p = byId.get(id); need(!!p && p.currentTeamId === userTeamId, 'You do not own one of those picks'); need(!lockedIds.has(id), 'A pick that was already used cannot be traded'); }
  for (const id of get) { const p = byId.get(id); need(!!p && p.currentTeamId === otherTeamId, 'They do not own one of those picks'); need(!lockedIds.has(id), 'A pick that was already used cannot be traded'); }
  const value = (ids: string[]) => ids.reduce((sum, id) => sum + byId.get(id)!.value, 0);
  need(value(give) >= T.pickTradeMargin * value(get), `They want more: your side is worth ${value(give)}, theirs ${value(get)}, and they ask for ${Math.round((T.pickTradeMargin - 1) * 100)}% more than they give`);
  return picks.map(p => give.includes(p.id) ? { ...p, currentTeamId: otherTeamId } : get.includes(p.id) ? { ...p, currentTeamId: userTeamId } : p);
}

/**
 * Signs a free agent during the season. Same rules as the offseason market: the roster limit and the cap, at the
 * price a long unsigned player asks (the floor of the falling ask). Dead cap from earlier releases is not tracked
 * outside the offseason (documented debt).
 */
export function signFreeAgentNow(players: Player[], userTeamId: string, cap: number, year: number, playerId: string, years?: number): Player[] {
  const player = players.find(p => p.id === playerId);
  need(!!player && player.teamId === FREE_AGENT, 'That player is no longer available');
  const roster = players.filter(p => p.teamId === userTeamId);
  need(roster.length < T.rosterMax, `Your roster is full (${T.rosterMax}). Release someone first.`);
  const length = years ?? yearsForAge(player!.age);
  need(length >= 1 && length <= 5, 'A contract runs 1 to 5 years');
  const contract = offerFor(player!, cap, year, T.faWaves, false, length);
  const free = capSpace(roster, cap, 0);
  need(contract.capHit <= free, `Not enough cap space: the deal costs $${contract.capHit}M and you have $${free}M`);
  return players.map(p => p.id === playerId ? { ...p, teamId: userTeamId, morale: Math.max(p.morale, 75), contract } : p);
}

/** What a free agent asks during the season, for display. */
export const inSeasonAsk = (player: Player, cap: number): number => askFor(player, cap, T.faWaves);
