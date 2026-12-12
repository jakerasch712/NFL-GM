import { Rng } from '../sim/rng';
import { Player } from '../../types';
import { Pos } from './tuning';

/** Standard normal draw (Box Muller) from a seeded generator. */
export function gaussian(rng: Rng): number {
  const u = Math.max(1e-12, rng.next());
  const v = rng.next();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export const round1 = (value: number) => Math.round(value * 10) / 10;
export const round2 = (value: number) => Math.round(value * 100) / 100;

/** A player on a franchise roster (not a free agent). */
export const isRostered = (player: Player) => player.teamId !== 'FA' && player.teamId !== '';
export const FREE_AGENT = 'FA';

export function byTeam(players: Player[]): Map<string, Player[]> {
  const out = new Map<string, Player[]>();
  for (const p of players) {
    const list = out.get(p.teamId);
    if (list) list.push(p); else out.set(p.teamId, [p]);
  }
  return out;
}

export const posOf = (player: Player): Pos => player.position as Pos;

/** An invalid offseason action. The message is written for the player to read. */
export class OffseasonError extends Error {}
