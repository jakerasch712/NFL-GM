import { Player } from '../../types';
import { FREE_AGENT } from './util';

/**
 * A working copy of the league's players for one offseason step. Mutable inside a step, converted back to an
 * array (same order, new players at the end) when the step returns.
 */
export class Book {
  private map = new Map<string, Player>();
  constructor(players: Player[]) { for (const p of players) this.map.set(p.id, p); }
  get(id: string) { return this.map.get(id); }
  set(player: Player) { this.map.set(player.id, player); }
  remove(id: string) { this.map.delete(id); }
  all(): Player[] { return [...this.map.values()]; }
  rosterOf(teamId: string): Player[] { return this.all().filter(p => p.teamId === teamId); }
  pool(): Player[] { return this.all().filter(p => p.teamId === FREE_AGENT); }
}
