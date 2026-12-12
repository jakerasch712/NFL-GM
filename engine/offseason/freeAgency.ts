/**
 * CPU side of the offseason market: re-signing, free agency waves, roster fill and cut down.
 * Works on a Book (a mutable copy of the players) and appends to an event list. Everything is seeded.
 */
import { Player } from '../../types';
import { createRng } from '../sim/rng';
import { Book } from './book';
import { capSpace } from './cap';
import { replacementPlayer } from './draftClass';
import { askFor, buildContract, offerFor, undraftedContract } from './market';
import { leagueStarterMean, needScores, positionQuantiles } from './needs';
import { OFFSEASON_TUNING as T, Pos, POSITIONS } from './tuning';
import { OffseasonEvent } from './types';
import { FREE_AGENT, posOf } from './util';

export interface Ctx {
  /** The season just finished. */
  year: number;
  draftYear: number;
  cap: number;
  teamIds: string[];
  userTeamId: string;
  deadCap: Record<string, number>;
  /** Money each team keeps free for its rookies, so the market does not spend it. */
  rookieReserve: Record<string, number>;
  events: OffseasonEvent[];
}

const label = (p: Player) => `${p.name} (${p.position} ${p.overall})`;
const space = (book: Book, ctx: Ctx, teamId: string) => capSpace(book.rosterOf(teamId), ctx.cap, ctx.deadCap[teamId] ?? 0);
const active = (roster: Player[]) => roster.filter(p => p.contract.yearsLeft > 0);

/** Sends a player to the free agent pool with an expired contract. */
export function toPool(book: Book, player: Player) {
  book.set({ ...player, teamId: FREE_AGENT, contract: { ...player.contract, yearsLeft: 0, capHit: 0 } });
}

/**
 * The CPU teams decide on their expiring players, best first. A starter is re-signed with a high chance, depth with
 * a low one; old and weak players never. The team must have the cap space for the new deal.
 */
export function cpuResign(book: Book, ctx: Ctx) {
  for (const teamId of ctx.teamIds) {
    if (teamId === ctx.userTeamId) continue;
    const rng = createRng(`offseason/${ctx.year}/resign/${teamId}`);
    const roster = book.rosterOf(teamId);
    const expiring = roster.filter(p => p.contract.yearsLeft <= 0).sort((a, b) => b.overall - a.overall);
    let released = 0, kept = 0;
    for (const player of expiring) {
      const group = roster.filter(p => p.position === player.position).sort((a, b) => b.overall - a.overall);
      const isStarter = group.findIndex(p => p.id === player.id) < T.starters[posOf(player)] + 1;
      const hopeless = player.age >= 34 && player.overall < T.resignMinOverallAfter33;
      const keep = !hopeless && rng.chance(isStarter ? T.resignChanceStarter : T.resignChanceDepth);
      const ask = askFor(player, ctx.cap, 0, true);
      if (keep && space(book, ctx, teamId) - (ctx.rookieReserve[teamId] ?? 0) - T.cpuCapHeadroom >= ask) {
        book.set({ ...player, contract: offerFor(player, ctx.cap, ctx.draftYear, 0, true) });
        kept++;
      } else {
        toPool(book, player);
        released++;
      }
    }
    if (kept + released > 0) ctx.events.push({ kind: 'expire', teamId, text: `${teamId}: ${kept} re-signed, ${released} to free agency` });
  }
}

/** One CPU signing: the biggest need first, the best player at that position the team can afford. */
function signOne(book: Book, ctx: Ctx, teamId: string, wave: number, mean: Record<Pos, number>): boolean {
  const roster = book.rosterOf(teamId);
  if (roster.length >= T.rosterMax) return false;
  const free = space(book, ctx, teamId) - (ctx.rookieReserve[teamId] ?? 0) - T.cpuCapHeadroom;
  const needs = needScores(roster, mean);
  const order = POSITIONS.filter(pos => needs[pos] >= 0.5).sort((a, b) => needs[b] - needs[a]);
  const pool = book.pool();
  for (const pos of order) {
    const pick = pool.filter(p => posOf(p) === pos && p.age <= 36).sort((a, b) => b.overall - a.overall)
      .find(p => askFor(p, ctx.cap, wave) <= free);
    if (!pick) continue;
    book.set({ ...pick, teamId, morale: Math.max(pick.morale, 70), contract: offerFor(pick, ctx.cap, ctx.draftYear, wave) });
    ctx.events.push({ kind: 'sign', teamId, text: `${teamId} signed ${label(pick)}` });
    return true;
  }
  return false;
}

/** One free agency wave for every CPU team, in a seeded order that changes each wave. */
export function runWave(book: Book, ctx: Ctx, wave: number) {
  const rng = createRng(`offseason/${ctx.year}/wave/${wave}`);
  const teams = ctx.teamIds.filter(t => t !== ctx.userTeamId).map(t => ({ t, k: rng.next() })).sort((a, b) => a.k - b.k).map(x => x.t);
  const mean = leagueStarterMean(ctx.teamIds.map(t => book.rosterOf(t)));
  let signed = 0;
  for (const teamId of teams) for (let i = 0; i < T.signingsPerWave; i++) if (signOne(book, ctx, teamId, wave, mean)) signed++; else break;
  if (signed === 0) ctx.events.push({ kind: 'info', teamId: '', text: `Free agency wave ${wave + 1}: no signings` });
}

/**
 * Brings every team (the player's too) up to the positional minimum so the game can always field a lineup: the
 * cheapest useful free agent at the position, or a replacement level player when the pool has nobody.
 */
export function fillRosters(book: Book, ctx: Ctx, topUp = false) {
  const quantile = positionQuantiles(book.all());
  const wave = T.faWaves;
  for (const teamId of ctx.teamIds) {
    // Top up (to the depth target) is for CPU teams only: the player builds his own depth.
    if (topUp && teamId === ctx.userTeamId) continue;
    const target = topUp ? T.depthTarget : T.depthMinimum;
    let filled = 0;
    for (const pos of POSITIONS) {
      let have = active(book.rosterOf(teamId)).filter(p => posOf(p) === pos).length;
      while (have < target[pos]) {
        if (book.rosterOf(teamId).length >= T.rosterMax && (topUp || !makeRoom(book, ctx, teamId))) break;
        // Depth beyond the minimum is bought only with money the team has left; the headroom exists for exactly this.
        const free = space(book, ctx, teamId);
        if (topUp && free < T.minSalary * (ctx.cap / T.referenceCap)) break;
        const candidate = book.pool().filter(p => posOf(p) === pos && askFor(p, ctx.cap, wave) <= Math.max(free, T.minSalary))
          .sort((a, b) => b.overall - a.overall)[0];
        if (candidate) {
          book.set({ ...candidate, teamId, contract: offerFor(candidate, ctx.cap, ctx.draftYear, wave, false, 1) });
        } else {
          const id = `rp-${ctx.draftYear}-${teamId}-${pos}-${have}`;
          book.set(replacementPlayer(id, pos, quantile, buildContract(T.minSalary * (ctx.cap / T.referenceCap), 1, ctx.draftYear, 0), teamId, `offseason/${ctx.year}/replacement/${id}`));
        }
        filled++; have++;
      }
    }
    if (filled > 0) ctx.events.push({ kind: 'filler', teamId, text: topUp ? `${teamId}: ${filled} depth players signed` : `${teamId}${teamId === ctx.userTeamId ? ' (you)' : ''}: ${filled} depth players added to reach the roster minimum` });
  }
}

/** Frees one roster spot by releasing the weakest player at a position that has more than its minimum. */
function makeRoom(book: Book, ctx: Ctx, teamId: string): boolean {
  const roster = book.rosterOf(teamId);
  const counts = new Map<string, number>();
  roster.forEach(p => counts.set(p.position, (counts.get(p.position) ?? 0) + 1));
  const victim = [...roster].filter(p => (counts.get(p.position) ?? 0) > T.depthMinimum[posOf(p)]).sort((a, b) => a.overall - b.overall || b.age - a.age)[0];
  if (!victim) return false;
  toPool(book, victim);
  return true;
}

/**
 * A CPU team over the cap (rookie contracts can push it there) releases players until it is under: the most
 * expensive player who is not a starter and whose position stays above its minimum. A CPU team pays no dead cap
 * for this (documented simplification).
 */
export function fixCap(book: Book, ctx: Ctx) {
  for (const teamId of ctx.teamIds) {
    if (teamId === ctx.userTeamId) continue;
    let cut = 0;
    while (space(book, ctx, teamId) < 0) {
      const roster = book.rosterOf(teamId);
      const counts = new Map<string, number>();
      roster.forEach(p => counts.set(p.position, (counts.get(p.position) ?? 0) + 1));
      const rank = (p: Player) => roster.filter(q => q.position === p.position && q.overall > p.overall).length;
      const victim = roster.filter(p => p.contract.capHit > T.minSalary * (ctx.cap / T.referenceCap) && rank(p) >= T.starters[posOf(p)] && (counts.get(p.position) ?? 0) > T.depthMinimum[posOf(p)])
        .sort((a, b) => b.contract.capHit - a.contract.capHit)[0];
      if (!victim) break;
      toPool(book, victim); cut++;
    }
    if (cut > 0) ctx.events.push({ kind: 'cut', teamId, text: `${teamId}: ${cut} released to get under the cap` });
  }
}

/** CPU teams over the roster limit release their weakest players (oldest first on a tie). The player's team is not touched. */
export function trimRosters(book: Book, ctx: Ctx) {
  for (const teamId of ctx.teamIds) {
    if (teamId === ctx.userTeamId) continue;
    const roster = book.rosterOf(teamId);
    const over = roster.length - T.rosterMax;
    if (over <= 0) continue;
    // Never cut below the positional minimum.
    const counts = new Map<string, number>();
    roster.forEach(p => counts.set(p.position, (counts.get(p.position) ?? 0) + 1));
    const candidates = [...roster].sort((a, b) => a.overall - b.overall || b.age - a.age);
    let cut = 0;
    for (const p of candidates) {
      if (cut >= over) break;
      if ((counts.get(p.position) ?? 0) <= T.depthMinimum[posOf(p)]) continue;
      counts.set(p.position, (counts.get(p.position) ?? 0) - 1);
      toPool(book, p); cut++;
    }
    if (cut > 0) ctx.events.push({ kind: 'cut', teamId, text: `${teamId}: ${cut} released to reach ${T.rosterMax}` });
  }
}

/** Undrafted prospects become free agents on minimum contracts. */
export function undraftedToPool(book: Book, players: Player[], ctx: Ctx) {
  for (const p of players) book.set({ ...p, teamId: FREE_AGENT, contract: undraftedContract(ctx.draftYear, ctx.cap) });
}
