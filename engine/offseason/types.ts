/** Offseason model. Plain JSON, saved with the franchise (schema version 3). */
export type OffseasonStage = 'resign' | 'freeAgency' | 'draft' | 'ready';

export interface OffseasonEvent {
  kind: 'retire' | 'expire' | 'resign' | 'release' | 'sign' | 'draft' | 'cut' | 'filler' | 'info';
  teamId: string;
  text: string;
}

export interface DraftSelection {
  pickId: string;
  pickNumber: number;
  round: number;
  teamId: string;
  prospectId: string;
  playerId: string;
  name: string;
  position: string;
  overall: number;
}

export interface DraftState {
  draftYear: number;
  /** Pick ids in the order they are made. */
  order: string[];
  /** Index of the next pick to be made. */
  index: number;
  selections: DraftSelection[];
  complete: boolean;
}

export interface OffseasonState {
  /** The season just finished. The new league year is year + 1. */
  year: number;
  draftYear: number;
  /** Salary cap of the new league year. */
  cap: number;
  stage: OffseasonStage;
  /** Ids of the player's own players whose contracts ended and who wait for a decision. */
  expiring: string[];
  /** Free agency waves the CPU teams have played, 0 to the number of waves. */
  faWave: number;
  /** Dead money charged to each team this league year from released players. */
  deadCap: Record<string, number>;
  draft: DraftState | null;
  /** Newest last. Capped, so a save does not grow without bound. */
  events: OffseasonEvent[];
}

/** A player who left the game. Slim on purpose: the full player is not kept. */
export interface RetiredRecord {
  id: string;
  name: string;
  position: string;
  age: number;
  overall: number;
  teamId: string;
  year: number;
  hallOfFameEligible: boolean;
}

export const MAX_EVENTS = 600;
