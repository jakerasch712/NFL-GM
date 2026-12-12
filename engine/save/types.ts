/**
 * Save game model. A save is an envelope (meta) around one franchise snapshot (state). The envelope carries a
 * schema version so old saves can be migrated forward and saves from a newer build are refused, never overwritten.
 */
import { SeasonState, SeasonSummary } from '../season';
import type { OffseasonState, RetiredRecord } from '../offseason/types';
import { Coach, DraftPick, DraftProspect, HeadCoachProfile, LastGameResult, LeagueState, Player, Scout, TradeRecord } from '../../types';

/** Bump when FranchiseState changes shape and add a migration for the previous version in migrations.ts. */
export const SAVE_SCHEMA_VERSION = 3;
export const SAVE_FORMAT = 'nfl-gm-save';

/** Everything that makes up a franchise. Plain JSON only: no Date, Map, Set, class instances or functions. */
export interface FranchiseState {
  selectedTeamId: string | null;
  currentView: string;
  teams: Record<string, any>;
  allPlayers: Player[];
  coaches: Coach[];
  tradeHistory: TradeRecord[];
  prospects: DraftProspect[];
  scouts: Scout[];
  picks: DraftPick[];
  teamBudget: number;
  coachProfile: HeadCoachProfile;
  leagueState: LeagueState;
  lastGameResult: LastGameResult | null;
  /** The schedule, every score and the playoff bracket. Team records are derived from it (added in schema 2). */
  season: SeasonState;
  /** One line per finished season (added in schema 2). */
  seasonHistory: SeasonSummary[];
  /** The offseason in progress, or null during a season (added in schema 3). */
  offseason: OffseasonState | null;
  /** Players who retired, one slim record each (added in schema 3). */
  retired: RetiredRecord[];
}

export type SaveKind = 'auto' | 'auto_previous' | 'manual';

export interface SaveMeta {
  id: string;
  name: string;
  kind: SaveKind;
  schemaVersion: number;
  createdAt: string;
  savedAt: string;
  /** Approximate size of the snapshot in bytes, for the slot list. */
  bytes: number;
  summary: { teamId: string | null; teamName: string; year: number; week: number; phase: string; players: number };
}

export interface SaveGame {
  meta: SaveMeta;
  state: FranchiseState;
}

export type SaveErrorCode = 'bad_format' | 'too_new' | 'corrupt' | 'invalid_state' | 'storage';

export class SaveError extends Error {
  constructor(public code: SaveErrorCode, message: string) {
    super(message);
    this.name = 'SaveError';
  }
}
