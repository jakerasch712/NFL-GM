/**
 * The single store. One reducer owns the whole franchise (the same object the save system writes), so every change
 * goes through a named action and every rule runs in a pure function that can be tested without a screen.
 *
 *   state    = { franchise, weeklySummary, offseasonError }     franchise is exactly what gets saved
 *   actions  = load, selectTeam, setView, patch, advance, coachedGame, offseason, finishOffseason, signFreeAgent
 *
 * Rules: no Math.random, no Date, no I/O in the reducer. The weekly player progression service still uses Math.random,
 * so the screen runs it first and hands its result to `advance` (documented debt: seed it, then move it in here).
 */
import { SetStateAction } from 'react';
import {
  AppView, Coach, DraftPick, DraftProspect, HeadCoachProfile, LastGameResult, LeagueState, LeaguePhase, Player, ProgressionWeekSummary, Scout, TradeRecord
} from '../types';
import { DRAFT_CLASS, INITIAL_PICKS, MOCK_COACHES, MOCK_PLAYERS, MOCK_SCOUTS, TEAMS_DB } from '../constants';
import { INITIAL_HEAD_COACH_PROFILE, createWeeklyAgenda } from '../data/hc09Data';
import { CALIBRATION } from '../engine/calibrationData';
import { FranchiseState } from '../engine/save';
import {
  advanceFranchise, applyRecords, buildSimLeague, createSeason, recordCoachedResult, seasonTeams, startNextSeason
} from '../engine/season';
import {
  beginOffseason, capSpace, draftProspect, endResign, finishOffseason, OffseasonError, releasePlayer, resignPlayer, runFreeAgencyWave, signFreeAgent,
  signFreeAgentNow, simDraft, startDraft, Step, tradeDraftPicks
} from '../engine/offseason';

export interface StoreState {
  franchise: FranchiseState;
  /** Result of the last weekly progression, shown once in a modal. Not saved. */
  weeklySummary: ProgressionWeekSummary | null;
  /** Message of the last refused offseason or market action. Not saved. */
  actionError: string | null;
}

/** Fields of the franchise that the older screens edit through a setter. */
export type PatchKey = 'teams' | 'allPlayers' | 'coaches' | 'tradeHistory' | 'prospects' | 'scouts' | 'picks' | 'teamBudget' | 'coachProfile' | 'leagueState' | 'lastGameResult' | 'seasonHistory';
export interface PatchValues {
  teams: Record<string, any>; allPlayers: Player[]; coaches: Coach[]; tradeHistory: TradeRecord[]; prospects: DraftProspect[]; scouts: Scout[]; picks: DraftPick[];
  teamBudget: number; coachProfile: HeadCoachProfile; leagueState: LeagueState; lastGameResult: LastGameResult | null; seasonHistory: FranchiseState['seasonHistory'];
}

export type OffseasonOp =
  | { op: 'resign'; playerId: string; years?: number }
  | { op: 'endResign' }
  | { op: 'sign'; playerId: string; years?: number }
  | { op: 'release'; playerId: string }
  | { op: 'wave' }
  | { op: 'startDraft' }
  | { op: 'draft'; prospectId: string }
  | { op: 'simDraft'; toEnd: boolean }
  | { op: 'tradePicks'; otherTeamId: string; give: string[]; get: string[] };

export type Action =
  | { type: 'load'; state: FranchiseState }
  | { type: 'selectTeam'; teamId: string }
  | { type: 'setView'; view: AppView }
  | { [K in PatchKey]: { type: 'patch'; key: K; update: SetStateAction<PatchValues[K]> } }[PatchKey]
  /** Advance Week. `progression` is the weekly development result, computed by the screen. */
  | { type: 'advance'; progression: { players: Player[]; summary: ProgressionWeekSummary } | null }
  | { type: 'coachedGame'; result: LastGameResult }
  | { type: 'offseason' } & OffseasonOp
  | { type: 'finishOffseason' }
  | { type: 'signFreeAgent'; playerId: string; years?: number }
  | { type: 'dismissSummary' }
  | { type: 'clearError' };

export function createInitialState(): StoreState {
  return {
    franchise: {
      selectedTeamId: null, currentView: AppView.DASHBOARD, teams: TEAMS_DB, allPlayers: MOCK_PLAYERS, coaches: MOCK_COACHES, tradeHistory: [],
      prospects: DRAFT_CLASS, scouts: MOCK_SCOUTS, picks: INITIAL_PICKS, teamBudget: 255.4, coachProfile: INITIAL_HEAD_COACH_PROFILE,
      leagueState: { currentPhase: LeaguePhase.REGULAR_SEASON, week: 1, year: 2027, salaryCap: 255.4, difficulty: 'Simulation' }, lastGameResult: null,
      season: createSeason(2027, seasonTeams(TEAMS_DB)), seasonHistory: [], offseason: null, retired: []
    },
    weeklySummary: null, actionError: null
  };
}

const resolve = <T,>(update: SetStateAction<T>, prev: T): T => typeof update === 'function' ? (update as (p: T) => T)(prev) : update;

const stepOf = (f: FranchiseState): Step | null =>
  f.offseason ? { league: { players: f.allPlayers, prospects: f.prospects, picks: f.picks, retired: f.retired }, offseason: f.offseason } : null;

/** Writes an offseason step back into the franchise. */
function withStep(f: FranchiseState, step: Step): FranchiseState {
  const draftPhase = step.offseason.stage === 'draft' || step.offseason.stage === 'ready';
  return {
    ...f, allPlayers: step.league.players, prospects: step.league.prospects, picks: step.league.picks, retired: step.league.retired, offseason: step.offseason,
    leagueState: { ...f.leagueState, currentPhase: draftPhase ? LeaguePhase.OFFSEASON_DRAFT : LeaguePhase.OFFSEASON_FA }
  };
}

const setupOf = (f: FranchiseState) => ({ teams: seasonTeams(f.teams), userTeamId: f.selectedTeamId! });

/** Advance Week, or open the offseason once the season is over. */
function advance(f: FranchiseState, progression: { players: Player[] } | null): FranchiseState {
  if (!f.selectedTeamId) return f;
  if (f.season.status === 'complete') {
    if (f.offseason) return { ...f, currentView: AppView.OFFSEASON };
    const started = beginOffseason({
      league: { players: f.allPlayers, prospects: f.prospects, picks: f.picks, retired: f.retired }, season: f.season, setup: setupOf(f), previousCap: f.leagueState.salaryCap
    });
    return { ...withStep(f, started), currentView: AppView.OFFSEASON, leagueState: { ...f.leagueState, currentPhase: LeaguePhase.OFFSEASON_FA, salaryCap: started.offseason.cap } };
  }
  if (f.offseason) return { ...f, currentView: AppView.OFFSEASON };

  const players = progression?.players ?? f.allPlayers;
  const out = advanceFranchise({
    season: f.season, teams: f.teams, leagueState: f.leagueState, seasonHistory: f.seasonHistory, selectedTeamId: f.selectedTeamId, league: buildSimLeague(players, CALIBRATION)
  });
  const opponent = out.nextOpponentId ? f.teams[out.nextOpponentId] : null;
  return {
    ...f, allPlayers: players, season: out.season, seasonHistory: out.seasonHistory, leagueState: out.leagueState, lastGameResult: out.userResult ?? f.lastGameResult,
    coachProfile: {
      ...f.coachProfile,
      weeklyAgenda: createWeeklyAgenda(out.leagueState.week, opponent ? `${opponent.city} ${opponent.name}` : 'No game this week'),
      completedAgendaDays: 0, opponentPrepScore: 30, coachPoints: f.coachProfile.coachPoints + 75, totalCpEarned: f.coachProfile.totalCpEarned + 75
    }
  };
}

function runOp(f: FranchiseState, a: OffseasonOp): FranchiseState {
  const step = stepOf(f);
  if (!step) throw new OffseasonError('There is no offseason in progress');
  const setup = setupOf(f);
  switch (a.op) {
    case 'resign': return withStep(f, resignPlayer(step, setup, a.playerId, a.years));
    case 'endResign': return withStep(f, endResign(step, setup));
    case 'sign': return withStep(f, signFreeAgent(step, setup, a.playerId, a.years));
    case 'release': return withStep(f, releasePlayer(step, setup, a.playerId));
    case 'wave': return withStep(f, runFreeAgencyWave(step, setup));
    case 'startDraft': return withStep(f, startDraft(step, setup));
    case 'draft': return withStep(f, draftProspect(step, setup, a.prospectId));
    case 'simDraft': return withStep(f, simDraft(step, setup, a.toEnd));
    case 'tradePicks': return withStep(f, tradeDraftPicks(step, setup, a.otherTeamId, a.give, a.get));
  }
}

/** The offseason is over: new cap, new rosters, a fresh schedule, records back to zero. */
function finish(f: FranchiseState): FranchiseState {
  const step = stepOf(f);
  if (!step || !f.selectedTeamId) throw new OffseasonError('There is no offseason in progress');
  const done = finishOffseason(step, setupOf(f));
  const next = startNextSeason(f.season, f.teams, { ...f.leagueState, salaryCap: done.cap });
  return {
    ...f, allPlayers: done.league.players, prospects: done.league.prospects, picks: done.league.picks, retired: done.league.retired, offseason: null,
    teamBudget: capSpace(done.league.players.filter(p => p.teamId === f.selectedTeamId), done.cap, step.offseason.deadCap[f.selectedTeamId] ?? 0),
    season: next.season, teams: next.teams, leagueState: next.leagueState, lastGameResult: null, currentView: AppView.DASHBOARD,
    coachProfile: { ...f.coachProfile, weeklyAgenda: createWeeklyAgenda(1, 'Upcoming Opponent'), completedAgendaDays: 0, opponentPrepScore: 30 }
  };
}

function reduceFranchise(state: StoreState, action: Action): StoreState {
  const f = state.franchise;
  switch (action.type) {
    case 'load': return { franchise: action.state, weeklySummary: null, actionError: null };
    case 'selectTeam': return { ...state, franchise: { ...f, selectedTeamId: action.teamId } };
    case 'setView': return { ...state, franchise: { ...f, currentView: action.view }, actionError: null };
    case 'patch': {
      const key = action.key as PatchKey;
      const value = resolve(action.update as SetStateAction<any>, f[key]);
      return value === f[key] ? state : { ...state, franchise: { ...f, [key]: value } };
    }
    case 'advance': {
      const next = advance(f, action.progression);
      return { ...state, franchise: next, weeklySummary: action.progression && next !== f ? action.progression.summary : state.weeklySummary, actionError: null };
    }
    case 'coachedGame': {
      if (!f.selectedTeamId) return state;
      return { ...state, franchise: { ...f, lastGameResult: action.result, season: recordCoachedResult(f.season, f.selectedTeamId, action.result.week, action.result.userScore, action.result.opponentScore) } };
    }
    case 'offseason': return { ...state, franchise: runOp(f, action), actionError: null };
    case 'finishOffseason': return { ...state, franchise: finish(f), weeklySummary: null, actionError: null };
    case 'signFreeAgent': {
      if (!f.selectedTeamId) return state;
      return { ...state, franchise: { ...f, allPlayers: signFreeAgentNow(f.allPlayers, f.selectedTeamId, f.leagueState.salaryCap, f.leagueState.year, action.playerId, action.years) }, actionError: null };
    }
    case 'dismissSummary': return { ...state, weeklySummary: null };
    case 'clearError': return { ...state, actionError: null };
  }
}

/**
 * The reducer. A refused action (OffseasonError) leaves the franchise untouched and puts the message in
 * `actionError` for the screen. Team records are rebuilt from the season after every change to it, so nothing edits them by hand.
 */
export function franchiseReducer(state: StoreState, action: Action): StoreState {
  let next: StoreState;
  try { next = reduceFranchise(state, action); } catch (e) {
    if (e instanceof OffseasonError) return { ...state, actionError: e.message };
    throw e;
  }
  if (next.franchise.season !== state.franchise.season) {
    const teams = applyRecords(next.franchise.teams, next.franchise.season);
    if (teams !== next.franchise.teams) next = { ...next, franchise: { ...next.franchise, teams } };
  }
  return next;
}
