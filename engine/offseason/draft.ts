/** The draft: order of picks, CPU selection, the player's selection, and the step from prospect to rookie. */
import { DraftPick, DraftProspect } from '../../types';
import { createRng } from '../sim/rng';
import { Book } from './book';
import { Ctx } from './freeAgency';
import { prospectToPlayer, trueOverall } from './draftClass';
import { rookieContract } from './market';
import { leagueStarterMean, needScores } from './needs';
import { OFFSEASON_TUNING as T, Pos } from './tuning';
import { DraftSelection, DraftState } from './types';
import { gaussian, OffseasonError, posOf } from './util';

export function startDraftState(draftYear: number, picks: DraftPick[]): DraftState {
  const order = picks.filter(p => p.year === draftYear).sort((a, b) => a.pickNumber - b.pickNumber).map(p => p.id);
  return { draftYear, order, index: 0, selections: [], complete: order.length === 0 };
}

export const pickOnClock = (state: DraftState, picks: DraftPick[]): DraftPick | undefined =>
  state.complete ? undefined : picks.find(p => p.id === state.order[state.index]);

/**
 * The CPU's choice for a team: the best displayed grade, plus a bonus for a position of need and a penalty for a
 * position that is already stocked, plus a little noise so two teams do not always agree. Kickers wait until the
 * late rounds. Teams see the displayed grade, not the hidden true overall, so scouting error produces busts and steals.
 */
export function cpuChoice(available: DraftProspect[], roster: { position: string; overall: number; contract: { yearsLeft: number } }[], mean: Record<Pos, number>, pick: DraftPick, seed: string): DraftProspect {
  const rng = createRng(seed);
  const needs = needScores(roster as any, mean);
  let best: DraftProspect | null = null, bestScore = -Infinity;
  for (const prospect of available.slice(0, 80)) {
    const pos = prospect.position as Pos;
    if (pos === 'K' && pick.round < T.cpuKickerRound) continue;
    const have = roster.filter(p => p.position === pos && p.contract.yearsLeft > 0).length;
    const bonus = needs[pos] >= 3 ? T.cpuNeedBonus : needs[pos] >= 1 ? T.cpuNeedBonus / 2 : have >= T.depthTarget[pos] ? -T.cpuOverstockPenalty : 0;
    const score = prospect.scoutingGrade + bonus + gaussian(rng) * T.cpuDraftNoise;
    if (score > bestScore) { bestScore = score; best = prospect; }
  }
  return best ?? available[0];
}

/**
 * Makes the pick on the clock. With `prospectId` the player chooses; without it the CPU chooses for the pick's owner.
 * Returns the selection and the prospects left. The rookie is added to the owner's roster with a scale contract.
 */
export function makePick(book: Book, remaining: DraftProspect[], state: DraftState, picks: DraftPick[], ctx: Ctx, prospectId?: string): { state: DraftState; remaining: DraftProspect[]; selection: DraftSelection } {
  const pick = pickOnClock(state, picks);
  if (!pick) throw new OffseasonError('The draft is over');
  const sorted = [...remaining].sort((a, b) => b.scoutingGrade - a.scoutingGrade);
  let prospect: DraftProspect | undefined;
  if (prospectId) {
    prospect = remaining.find(p => p.id === prospectId);
    if (!prospect) throw new OffseasonError('That prospect is no longer available');
  } else {
    const roster = book.rosterOf(pick.currentTeamId);
    const mean = leagueStarterMean(ctx.teamIds.map(t => book.rosterOf(t)));
    prospect = cpuChoice(sorted, roster, mean, pick, `offseason/${ctx.draftYear}/cpuPick/${pick.id}`);
  }
  const player = prospectToPlayer(prospect, pick.currentTeamId, rookieContract(pick.pickNumber, pick.round, ctx.draftYear, ctx.cap));
  book.set(player);
  const selection: DraftSelection = {
    pickId: pick.id, pickNumber: pick.pickNumber, round: pick.round, teamId: pick.currentTeamId, prospectId: prospect.id, playerId: player.id,
    name: prospect.name, position: prospect.position, overall: trueOverall(prospect)
  };
  const index = state.index + 1;
  if (pick.round === 1 || pick.currentTeamId === ctx.userTeamId) {
    ctx.events.push({ kind: 'draft', teamId: pick.currentTeamId, text: `Round ${pick.round}, pick ${pick.pickNumber}: ${pick.currentTeamId} select ${prospect.name} (${prospect.position}, grade ${prospect.scoutingGrade})` });
  }
  return {
    state: { ...state, index, selections: [...state.selections, selection], complete: index >= state.order.length },
    remaining: remaining.filter(p => p.id !== prospect!.id),
    selection
  };
}

export { posOf };
