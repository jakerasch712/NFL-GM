/**
 * The offseason as a state machine, wired between two seasons:
 *
 *   season over -> beginOffseason  (aging, retirement, contracts tick down, draft order and class, CPU re-signing)
 *   stage resign       the player decides on his own expiring contracts
 *   stage freeAgency   the player signs free agents, CPU teams sign in waves, prices fall as the market ages
 *   stage draft        the player picks when on the clock, the CPU picks for everyone else, undrafted rookies go to the pool
 *   stage ready        rosters are filled to the minimum and trimmed to 53; the player must be under the cap and the limit
 *   finishOffseason -> the app starts the next season
 *
 * Every function is pure: league and offseason state in, new state out. Invalid actions throw an OffseasonError
 * whose message is meant to be shown to the player.
 */
import { DraftPick, DraftProspect, Player } from '../../types';
import { SeasonState as Season } from '../season/types';
import { SeasonTeam } from '../season/types';
import { retiredRecord, retires, progressPlayer } from './aging';
import { Book } from './book';
import { capSpace, releaseCost } from './cap';
import { makePick, pickOnClock, startDraftState } from './draft';
import { draftOrder, buildPicks } from './draftOrder';
import { generateDraftClass } from './draftClass';
import { Ctx, cpuResign, fillRosters, fixCap, runWave, toPool, trimRosters, undraftedToPool } from './freeAgency';
import { askFor, capForYear, offerFor, rookieContract, yearsForAge } from './market';
import { positionQuantiles } from './needs';
import { OFFSEASON_TUNING as T } from './tuning';
import { MAX_EVENTS, OffseasonEvent, OffseasonState, RetiredRecord } from './types';
import { FREE_AGENT, OffseasonError, round2 } from './util';
import { tradePicks } from './transactions';

export { OffseasonError };
export interface League { players: Player[]; prospects: DraftProspect[]; picks: DraftPick[]; retired: RetiredRecord[] }
export interface Setup { teams: SeasonTeam[]; userTeamId: string }
export interface Step { league: League; offseason: OffseasonState }

const MAX_RETIRED = 800;

function makeCtx(league: League, off: OffseasonState, setup: Setup): Ctx {
  const reserve: Record<string, number> = {};
  for (const pick of league.picks) {
    if (pick.year !== off.draftYear) continue;
    reserve[pick.currentTeamId] = round2((reserve[pick.currentTeamId] ?? 0) + rookieContract(pick.pickNumber, pick.round, off.draftYear, off.cap).capHit);
  }
  return { year: off.year, draftYear: off.draftYear, cap: off.cap, teamIds: setup.teams.map(t => t.id), userTeamId: setup.userTeamId, deadCap: { ...off.deadCap }, rookieReserve: reserve, events: [] };
}

/** Writes the working state back: players in order, the event log (capped), dead cap. */
function commit(league: League, off: OffseasonState, book: Book, ctx: Ctx, patch: Partial<OffseasonState> = {}, extra: Partial<League> = {}): Step {
  const events = [...off.events, ...ctx.events].slice(-MAX_EVENTS);
  return { league: { ...league, ...extra, players: book.all() }, offseason: { ...off, deadCap: ctx.deadCap, events, ...patch } };
}

export interface BeginInput { league: League; season: Season; setup: Setup; previousCap: number }

/** Starts the offseason right after the Super Bowl. */
export function beginOffseason({ league, season, setup, previousCap }: BeginInput): Step {
  const year = season.year;
  const draftYear = year + 1;
  const cap = round2(previousCap * (1 + T.capGrowth));
  const events: OffseasonEvent[] = [];
  let book = new Book(league.players);

  // Free agents nobody signed all season are not kept forever: the weak and the old leave the game.
  const quantile = positionQuantiles(book.all());
  let outOfFootball = 0;
  for (const p of book.pool()) {
    if (p.age >= 33 || p.overall < quantile(p.position as any, 0.4)) { book.remove(p.id); outOfFootball++; }
  }

  // Everyone gets a year older; some retire; contracts tick down.
  const retired: RetiredRecord[] = [];
  for (const p of book.all()) {
    const next = progressPlayer(p, year);
    if (retires(next, year)) {
      book.remove(p.id);
      const record = retiredRecord(next, year);
      retired.push(record);
      if (p.teamId === setup.userTeamId || record.hallOfFameEligible || next.overall >= 85) {
        events.push({ kind: 'retire', teamId: p.teamId, text: `${next.name} (${next.position}, age ${next.age}, ${next.overall}) retired${record.hallOfFameEligible ? ' (Hall of Fame eligible)' : ''}` });
      }
      continue;
    }
    // Contracts run down only for rostered players; a free agent's old deal is irrelevant.
    book.set(p.teamId === FREE_AGENT ? next : { ...next, contract: { ...next.contract, yearsLeft: next.contract.yearsLeft - 1 } });
  }
  events.unshift({ kind: 'info', teamId: '', text: `${year + 1} league year: the salary cap rises to $${cap}M. ${retired.length} players retired, ${outOfFootball} unsigned free agents left the game.` });

  // Draft order, picks and the class.
  const order = draftOrder(season, setup.teams);
  const picks = buildPicks(draftYear, order, league.picks);
  const existing = new Set(league.prospects.map(p => p.id));
  const prospects = [...league.prospects, ...generateDraftClass(draftYear, positionQuantiles(book.all()), existing)];

  const off: OffseasonState = { year, draftYear, cap, stage: 'resign', expiring: [], faWave: 0, deadCap: {}, draft: null, events: [] };
  let working: League = { players: book.all(), prospects, picks, retired: [...league.retired, ...retired].slice(-MAX_RETIRED) };
  const ctx = makeCtx(working, off, setup);
  ctx.events.push(...events);
  book = new Book(working.players);
  cpuResign(book, ctx);
  const expiring = book.rosterOf(setup.userTeamId).filter(p => p.contract.yearsLeft <= 0).sort((a, b) => b.overall - a.overall).map(p => p.id);
  if (expiring.length) ctx.events.push({ kind: 'expire', teamId: setup.userTeamId, text: `Your team has ${expiring.length} expiring contracts to decide on.` });
  return commit(working, off, book, ctx, { expiring });
}

const need = (cond: boolean, message: string) => { if (!cond) throw new OffseasonError(message); };

/** Re-signs one of the player's expiring players at his asking price. */
export function resignPlayer(step: Step, setup: Setup, playerId: string, years?: number): Step {
  const { league, offseason: off } = step;
  need(off.stage === 'resign', 'Re-signing is closed');
  need(off.expiring.includes(playerId), 'That player is not waiting for a contract');
  const book = new Book(league.players);
  const player = book.get(playerId)!;
  const ctx = makeCtx(league, off, setup);
  const length = years ?? yearsForAge(player.age);
  need(length >= 1 && length <= 5, 'A contract runs 1 to 5 years');
  const contract = offerFor(player, off.cap, off.draftYear, 0, true, length);
  const free = capSpace(book.rosterOf(setup.userTeamId), off.cap, off.deadCap[setup.userTeamId] ?? 0);
  need(contract.capHit <= free, `Not enough cap space: the deal costs $${contract.capHit}M and you have $${free}M`);
  book.set({ ...player, contract, morale: Math.min(100, player.morale + 3) });
  ctx.events.push({ kind: 'resign', teamId: setup.userTeamId, text: `Re-signed ${player.name} (${player.position} ${player.overall}): ${length} years, $${contract.capHit}M a year` });
  return commit(league, off, book, ctx, { expiring: off.expiring.filter(id => id !== playerId) });
}

/** Closes re-signing. Players left on the list go to free agency. */
export function endResign(step: Step, setup: Setup): Step {
  const { league, offseason: off } = step;
  need(off.stage === 'resign', 'Re-signing is already closed');
  const book = new Book(league.players);
  const ctx = makeCtx(league, off, setup);
  for (const id of off.expiring) { const p = book.get(id); if (p) { toPool(book, p); ctx.events.push({ kind: 'release', teamId: setup.userTeamId, text: `${p.name} (${p.position} ${p.overall}) left for free agency` }); } }
  return commit(league, off, book, ctx, { expiring: [], stage: 'freeAgency' });
}

/** The price a free agent asks right now (it falls as waves pass). */
export const currentAsk = (player: Player, off: OffseasonState) => askFor(player, off.cap, off.faWave);

/** Signs a free agent for the player's team at his current asking price. */
export function signFreeAgent(step: Step, setup: Setup, playerId: string, years?: number): Step {
  const { league, offseason: off } = step;
  need(off.stage === 'freeAgency' || off.stage === 'ready', 'Free agency is not open');
  const book = new Book(league.players);
  const player = book.get(playerId);
  need(!!player && player.teamId === FREE_AGENT, 'That player is no longer available');
  const roster = book.rosterOf(setup.userTeamId);
  need(roster.length < T.rosterMax, `Your roster is full (${T.rosterMax}). Release someone first.`);
  const length = years ?? yearsForAge(player!.age);
  need(length >= 1 && length <= 5, 'A contract runs 1 to 5 years');
  const contract = offerFor(player!, off.cap, off.draftYear, off.faWave, false, length);
  const free = capSpace(roster, off.cap, off.deadCap[setup.userTeamId] ?? 0);
  need(contract.capHit <= free, `Not enough cap space: the deal costs $${contract.capHit}M and you have $${free}M`);
  const ctx = makeCtx(league, off, setup);
  book.set({ ...player!, teamId: setup.userTeamId, morale: Math.max(player!.morale, 75), contract });
  ctx.events.push({ kind: 'sign', teamId: setup.userTeamId, text: `Signed ${player!.name} (${player!.position} ${player!.overall}): ${length} years, $${contract.capHit}M a year` });
  return commit(league, off, book, ctx);
}

/** Releases one of the player's players. The unamortized bonus becomes dead cap this league year. */
export function releasePlayer(step: Step, setup: Setup, playerId: string): Step {
  const { league, offseason: off } = step;
  const book = new Book(league.players);
  const player = book.get(playerId);
  need(!!player && player.teamId === setup.userTeamId, 'That player is not on your roster');
  const ctx = makeCtx(league, off, setup);
  const { deadCap } = player!.contract.yearsLeft > 0 ? releaseCost(player!.contract) : { deadCap: 0 };
  if (deadCap > 0) ctx.deadCap[setup.userTeamId] = round2((ctx.deadCap[setup.userTeamId] ?? 0) + deadCap);
  toPool(book, player!);
  ctx.events.push({ kind: 'release', teamId: setup.userTeamId, text: `Released ${player!.name} (${player!.position} ${player!.overall})${deadCap > 0 ? `, $${deadCap}M dead cap` : ''}` });
  return commit(league, off, book, ctx, { expiring: off.expiring.filter(id => id !== playerId) });
}

/** One wave of CPU free agency. Prices fall for everyone still unsigned. */
export function runFreeAgencyWave(step: Step, setup: Setup): Step {
  const { league, offseason: off } = step;
  need(off.stage === 'freeAgency', 'Free agency is not open');
  need(off.faWave < T.faWaves, 'Free agency is over');
  const book = new Book(league.players);
  const ctx = makeCtx(league, off, setup);
  runWave(book, ctx, off.faWave);
  return commit(league, off, book, ctx, { faWave: off.faWave + 1 });
}

/** Plays the remaining waves, then opens the draft. */
export function startDraft(step: Step, setup: Setup): Step {
  let current = step;
  need(current.offseason.stage === 'freeAgency', 'The draft opens after free agency');
  while (current.offseason.faWave < T.faWaves) current = runFreeAgencyWave(current, setup);
  const draft = startDraftState(current.offseason.draftYear, current.league.picks);
  return { league: current.league, offseason: { ...current.offseason, stage: 'draft', draft } };
}

/** The pick on the clock, if the draft is running. */
export const onTheClock = (step: Step): DraftPick | undefined => step.offseason.draft ? pickOnClock(step.offseason.draft, step.league.picks) : undefined;

/** Runs the CPU picks until the player's pick comes up (or, with `toEnd`, until the draft is over, auto picking for the player too). */
export function simDraft(step: Step, setup: Setup, toEnd = false): Step {
  const { league, offseason: off } = step;
  need(off.stage === 'draft' && !!off.draft, 'The draft is not running');
  const book = new Book(league.players);
  const ctx = makeCtx(league, off, setup);
  let state = off.draft!;
  let remaining = league.prospects;
  for (;;) {
    const pick = pickOnClock(state, league.picks);
    if (!pick) break;
    if (!toEnd && pick.currentTeamId === setup.userTeamId) break;
    ({ state, remaining } = makePick(book, remaining, state, league.picks, ctx));
  }
  const next = commit(league, off, book, ctx, { draft: state }, { prospects: remaining });
  return state.complete ? finalizeDraft(next, setup) : next;
}

/** The player's pick. The CPU then picks on until the player is on the clock again (or the draft ends). */
export function draftProspect(step: Step, setup: Setup, prospectId: string): Step {
  const { league, offseason: off } = step;
  need(off.stage === 'draft' && !!off.draft, 'The draft is not running');
  const pick = pickOnClock(off.draft!, league.picks);
  need(!!pick && pick.currentTeamId === setup.userTeamId, 'You are not on the clock');
  const book = new Book(league.players);
  const ctx = makeCtx(league, off, setup);
  const made = makePick(book, league.prospects, off.draft!, league.picks, ctx, prospectId);
  const next = commit(league, off, book, ctx, { draft: made.state }, { prospects: made.remaining });
  return made.state.complete ? finalizeDraft(next, setup) : simDraft(next, setup, false);
}

/** After the last pick: undrafted prospects become free agents, one more market wave, minimum depth, CPU cut down. */
function finalizeDraft(step: Step, setup: Setup): Step {
  const { league, offseason: off } = step;
  const book = new Book(league.players);
  const ctx = makeCtx(league, off, setup);
  // A prospect not taken becomes an undrafted free agent: same id scheme as a draftee, minimum deal.
  const undrafted = league.prospects.map(p => ({ ...(prospectAsPlayer(p)) }));
  undraftedToPool(book, undrafted, ctx);
  runWave(book, ctx, T.faWaves);
  fixCap(book, ctx);
  fillRosters(book, ctx);
  fillRosters(book, ctx, true);
  trimRosters(book, ctx);
  fixCap(book, ctx);
  ctx.events.push({ kind: 'info', teamId: '', text: `Draft complete. ${undrafted.length} undrafted players joined the free agent pool.` });
  return commit(league, off, book, ctx, { stage: 'ready' }, { prospects: [], picks: league.picks.filter(p => p.year !== off.draftYear) });
}

import { prospectToPlayer } from './draftClass';
const prospectAsPlayer = (p: DraftProspect): Player => prospectToPlayer(p, FREE_AGENT, { years: 1, salary: 0, bonus: 0, guaranteed: 0, yearsLeft: 0, totalValue: 0, capHit: 0, deadCap: 0, voidYears: 0, startYear: 0, totalLength: 1 });

/** Trades picks with a CPU team during the offseason. Picks already used in the draft cannot move. */
export function tradeDraftPicks(step: Step, setup: Setup, otherTeamId: string, give: string[], get: string[]): Step {
  const { league, offseason: off } = step;
  const used = new Set(off.draft ? off.draft.order.slice(0, off.draft.index) : []);
  const picks = tradePicks(league.picks, setup.userTeamId, otherTeamId, give, get, used);
  const ctx = makeCtx(league, off, setup);
  ctx.events.push({ kind: 'info', teamId: setup.userTeamId, text: `Pick trade with ${otherTeamId}: ${give.length} picks out, ${get.length} in` });
  return commit(league, off, new Book(league.players), ctx, {}, { picks });
}

/** What stops the player from finishing the offseason. Empty means ready. */
export function readiness(step: Step, setup: Setup): string[] {
  const { league, offseason: off } = step;
  const problems: string[] = [];
  if (off.stage !== 'ready') problems.push('Finish the draft first');
  const roster = league.players.filter(p => p.teamId === setup.userTeamId);
  if (roster.length > T.rosterMax) problems.push(`Roster has ${roster.length} players, the limit is ${T.rosterMax}. Release ${roster.length - T.rosterMax}.`);
  const free = capSpace(roster, off.cap, off.deadCap[setup.userTeamId] ?? 0);
  if (free < 0) problems.push(`Over the cap by $${round2(-free)}M. Release players to get under $${off.cap}M.`);
  return problems;
}

/** Ends the offseason. The app then starts the next season with the cap and league this returns. */
export function finishOffseason(step: Step, setup: Setup): { league: League; cap: number; draftYear: number } {
  const problems = readiness(step, setup);
  if (problems.length) throw new OffseasonError(problems.join(' '));
  return { league: step.league, cap: step.offseason.cap, draftYear: step.offseason.draftYear };
}

export { capForYear };
