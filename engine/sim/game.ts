/**
 * The game loop: one `stepGame` call resolves one snap (or one nullifying penalty) and returns a new state
 * plus an event. State is never mutated. Randomness comes only from the seed in the state, so a game can be
 * replayed, resumed from any saved state, or simulated to the end with `simulateGame`.
 */
import { sampleQuantiles } from '../simCalibration';
import {
  kickoffStart, missedFieldGoalBallOn, penaltyRate, PlayEnv, resolveConversion, resolveFieldGoal, resolvePass,
  resolvePenalty, resolvePunt, resolveRun
} from './plays';
import { chooseCall, chooseTempo } from './playCalling';
import { clamp, createRng, Rng } from './rng';
import { matchupEdges, withBonus } from './units';
import {
  DRIVE_RESULTS, DriveResult, GameState, PlayCall, PlayEvent, PlayOutcome, SimContext, TargetPosition, TeamSide, TeamStats, Tempo
} from './types';

const other = (side: TeamSide): TeamSide => (side === 'home' ? 'away' : 'home');

export function emptyStats(): TeamStats {
  const driveResults = Object.fromEntries(DRIVE_RESULTS.map(result => [result, 0])) as Record<DriveResult, number>;
  return {
    plays: 0, passAttempts: 0, completions: 0, passYards: 0, sacks: 0, sackYards: 0, scrambles: 0, scrambleYards: 0, rushAttempts: 0, rushYards: 0,
    interceptions: 0, fumblesLost: 0, downs: [0, 1, 2, 3, 4].map(() => ({ plays: 0, yards: 0, conversions: 0 })), penalties: 0, penaltyYards: 0, fieldGoalAttempts: 0, fieldGoalsMade: 0, extraPointAttempts: 0, extraPointsMade: 0,
    twoPointAttempts: 0, twoPointsMade: 0, punts: 0, fourthDownAttempts: 0, fourthDownConversions: 0, touchdowns: 0, drives: 0, driveResults
  };
}

function cloneState(state: GameState): GameState {
  const stats = (side: TeamSide): TeamStats => ({ ...state.stats[side], driveResults: { ...state.stats[side].driveResults }, downs: state.stats[side].downs.map(entry => ({ ...entry })) });
  return {
    ...state,
    score: { ...state.score },
    timeouts: { ...state.timeouts },
    overtime: { ...state.overtime },
    stats: { home: stats('home'), away: stats('away') }
  };
}

const startingDistance = (ballOn: number) => Math.min(10, 100 - ballOn);

/** The kickoff that opens the game. The coin toss and the opening kick are seeded like everything else. */
export function createGame(seed: string | number, ctx: SimContext): GameState {
  const rng = createRng(`${seed}/start`);
  const receiver: TeamSide = rng.chance(0.5) ? 'home' : 'away';
  const ballOn = kickoffStart(ctx.cal, rng.fork('kickoff'));
  return {
    seed: String(seed), playNumber: 0, quarter: 1, clock: ctx.tuning.quarterSeconds, possession: receiver, ballOn, down: 1, distance: startingDistance(ballOn),
    score: { home: 0, away: 0 }, timeouts: { home: 3, away: 3 }, openingReceiver: receiver, overtime: { drivesEnded: 0, firstDriveTouchdown: false },
    drivePlays: 0, stats: { home: emptyStats(), away: emptyStats() }, final: false
  };
}

type NextStart = { type: 'kickoff'; receiver: TeamSide } | { type: 'spot'; team: TeamSide; ballOn: number };

export interface StepInput { call?: PlayCall; tempo?: Tempo }

/** Resolves one snap. With no input the CPU calls the play and sets the tempo. */
export function stepGame(state: GameState, ctx: SimContext, input: StepInput = {}): { state: GameState; event: PlayEvent } {
  if (state.final) throw new Error('stepGame: the game is over');
  const { cal, tuning } = ctx;
  const rng = createRng(`${state.seed}/p${state.playNumber}`);
  const off = state.possession;
  const def = other(off);
  const call = input.call ?? chooseCall(state, ctx, rng.fork('call'));
  const tempo = input.tempo ?? chooseTempo(state, ctx);

  const next = cloneState(state);
  next.playNumber += 1;
  const stats = next.stats[off];

  const edges = matchupEdges(
    off === 'home' ? withBonus(ctx.home.units, tuning.homeFieldRatingBonus) : ctx.away.units,
    def === 'home' ? withBonus(ctx.home.units, tuning.homeFieldRatingBonus) : ctx.away.units,
    ctx.leagueAverage, tuning
  );
  const env: PlayEnv = { cal, tuning, conditions: ctx.conditions, edges, ballOn: state.ballOn, rng: rng.fork('play') };

  const event: PlayEvent = {
    playNumber: state.playNumber, quarter: state.quarter, clockBefore: state.clock, offense: off, down: state.down, distance: state.distance,
    ballOn: state.ballOn, call, outcome: 'run', yards: 0, secondsUsed: 0, firstDown: false, description: ''
  };

  // ----- Penalty that nullifies a run or pass snap -----
  const isScrimmage = call.kind === 'pass' || call.kind === 'run';
  if (isScrimmage && rng.fork('penalty').chance(penaltyRate(cal))) {
    const penalty = resolvePenalty(cal, rng.fork('penaltyDetail'));
    const against = penalty.on === 'offense' ? off : def;
    next.stats[against].penalties += 1;
    next.stats[against].penaltyYards += penalty.yards;
    if (penalty.on === 'offense') {
      const lost = Math.min(penalty.yards, Math.floor(state.ballOn / 2));
      next.ballOn = state.ballOn - lost;
      next.distance = state.distance + lost;
      event.yards = -lost;
    } else {
      const gained = Math.min(penalty.yards, Math.floor((100 - state.ballOn) / 2));
      next.ballOn = state.ballOn + gained;
      event.yards = gained;
      if (gained >= state.distance || penalty.automaticFirstDown) { next.down = 1; next.distance = startingDistance(next.ballOn); event.firstDown = true; }
      else next.distance = state.distance - gained;
    }
    event.outcome = 'penalty';
    event.penalty = { on: penalty.on, yards: penalty.yards };
    event.description = `Penalty on the ${penalty.on}, ${penalty.yards} yards. Replay the down.`;
    return finishNonDrive(next, state, ctx, rng, event, 'penalty', tempo);
  }

  // ----- Resolve the play -----
  let outcome: PlayOutcome = 'run';
  let yards = 0;
  let touchdown = false;
  let fumbleLost = false;
  let interception = false;
  let airYards: number | undefined;
  let target: TargetPosition | undefined;
  let result: DriveResult | null = null;   // set when the drive ends on this snap
  let nextStart: NextStart | null = null;  // where the next drive begins when it does
  let scoreFor: { side: TeamSide; kind: 'touchdown' | 'fieldGoal' | 'safety' } | null = null;
  let description = '';

  if (call.kind === 'kneel') {
    outcome = 'kneel';
    yards = -Math.min(1, state.ballOn - 1);
    description = 'The quarterback takes a knee.';
  } else if (call.kind === 'punt') {
    stats.punts += 1;
    const punt = resolvePunt(env);
    outcome = 'punt';
    result = 'punt';
    nextStart = { type: 'spot', team: def, ballOn: punt.receivingBallOn };
    description = punt.blocked ? 'The punt is blocked.' : punt.touchback ? `Punt of ${punt.grossYards} yards into the end zone. Touchback.` : `Punt of ${punt.grossYards} yards, returned ${punt.returnYards}.`;
  } else if (call.kind === 'fieldGoal') {
    stats.fieldGoalAttempts += 1;
    const kick = resolveFieldGoal(env);
    if (kick.made) {
      stats.fieldGoalsMade += 1;
      next.score[off] += 3;
      outcome = 'fieldGoalMade';
      result = 'fieldGoal';
      scoreFor = { side: off, kind: 'fieldGoal' };
      nextStart = { type: 'kickoff', receiver: def };
      description = `${kick.distance} yard field goal is good.`;
    } else {
      outcome = 'fieldGoalMissed';
      result = 'missedFieldGoal';
      nextStart = { type: 'spot', team: def, ballOn: missedFieldGoalBallOn(state.ballOn) };
      description = `${kick.distance} yard field goal is no good.`;
    }
  } else {
    if (state.down === 4) stats.fourthDownAttempts += 1;
    stats.plays += 1;
    if (call.kind === 'run') {
      const run = resolveRun(env, state.distance, state.down);
      outcome = 'run'; yards = run.yards; touchdown = run.touchdown; fumbleLost = run.fumbleLost;
      stats.rushAttempts += 1; stats.rushYards += yards;
      description = `Run for ${yards} yards.`;
    } else {
      const pass = resolvePass(env, state.distance, call.depth, state.down);
      if (pass.kind === 'scramble') {
        outcome = 'scramble'; yards = pass.yards; touchdown = pass.touchdown; fumbleLost = pass.fumbleLost;
        stats.scrambles += 1; stats.scrambleYards += yards;
        description = `Quarterback scrambles for ${yards} yards.`;
      } else if (pass.kind === 'sack') {
        outcome = 'sack'; yards = pass.yards; fumbleLost = pass.fumbleLost;
        stats.sacks += 1; stats.sackYards += yards;
        description = `Sacked for ${-yards} yards.`;
      } else if (pass.kind === 'completion') {
        outcome = 'completion'; yards = pass.yards; touchdown = pass.touchdown; fumbleLost = pass.fumbleLost; airYards = pass.airYards; target = pass.target;
        stats.passAttempts += 1; stats.completions += 1; stats.passYards += yards;
        description = `Complete to the ${pass.target} for ${yards} yards.`;
      } else if (pass.kind === 'incompletion') {
        outcome = 'incompletion'; airYards = pass.airYards; target = pass.target; stats.passAttempts += 1;
        description = `Incomplete, intended for the ${pass.target}.`;
      } else {
        outcome = 'interception'; interception = true; airYards = pass.airYards; target = pass.target; stats.passAttempts += 1;
        description = 'Intercepted.';
      }
    }
  }

  // ----- Apply the play to the field -----
  const spot = state.ballOn + (interception ? (airYards ?? 0) : yards);
  const turnoverHappened = interception || (fumbleLost && !touchdown);

  if (touchdown) {
    stats.touchdowns += 1;
    const points = scoreTouchdown(next, off, cal, rng.fork('conversion'));
    event.points = { side: off, total: points.total, kind: 'touchdown', conversion: points.result };
    result = 'touchdown';
    nextStart = { type: 'kickoff', receiver: def };
    description = `Touchdown. ${description}`;
  } else if (turnoverHappened) {
    event.turnover = interception ? 'interception' : 'fumble';
    if (interception) stats.interceptions += 1; else stats.fumblesLost += 1;
    const defensiveTdShare = cal.drives.resultShare.oppTouchdown / (cal.drives.resultShare.oppTouchdown + cal.drives.resultShare.turnover);
    if (rng.fork('defensiveTd').chance(defensiveTdShare)) {
      next.stats[def].touchdowns += 1;
      const points = scoreTouchdown(next, def, cal, rng.fork('conversion'));
      event.points = { side: def, total: points.total, kind: 'touchdown', conversion: points.result };
      event.defensiveTouchdown = true;
      result = 'oppTouchdown';
      nextStart = { type: 'kickoff', receiver: off };
      description += ' Returned for a touchdown.';
    } else {
      result = 'turnover';
      nextStart = { type: 'spot', team: def, ballOn: spot >= 100 ? 20 : clamp(100 - spot, 1, 99) };
      if (!interception) description += ' Fumble lost.';
    }
  } else if (spot <= 0 && call.kind !== 'punt' && call.kind !== 'fieldGoal') {
    next.score[def] += 2;
    scoreFor = { side: def, kind: 'safety' };
    event.points = { side: def, total: 2, kind: 'safety' };
    result = 'safety';
    nextStart = { type: 'kickoff', receiver: def };
    description += ' Safety.';
  } else if (isScrimmage || call.kind === 'kneel') {
    const firstDown = yards >= state.distance && call.kind !== 'kneel';
    next.ballOn = clamp(spot, 1, 99);
    if (firstDown) {
      next.down = 1; next.distance = startingDistance(next.ballOn); event.firstDown = true;
      if (state.down === 4) stats.fourthDownConversions += 1;
    } else if (state.down === 4) {
      result = 'turnoverOnDowns';
      event.turnover = 'downs';
      nextStart = { type: 'spot', team: def, ballOn: clamp(100 - next.ballOn, 1, 99) };
    } else {
      next.down = state.down + 1;
      next.distance = state.distance - yards;
    }
  }
  if (touchdown && state.down === 4) stats.fourthDownConversions += 1;
  if (isScrimmage) {
    const entry = stats.downs[state.down];
    entry.plays += 1;
    entry.yards += interception ? 0 : yards;
    if (touchdown || event.firstDown) entry.conversions += 1;
  }
  if (scoreFor === null && event.points) scoreFor = { side: event.points.side, kind: event.points.kind };

  event.outcome = outcome;
  event.yards = interception ? 0 : yards;
  event.airYards = airYards;
  event.target = target;
  event.description = description;

  // ----- Clock -----
  const seconds = clockSeconds(ctx, outcome, result, scoreFor !== null || result === 'touchdown' || result === 'fieldGoal', tempo, rng.fork('clock'));
  const used = Math.min(state.clock, seconds);
  event.secondsUsed = used;
  next.clock = state.clock - used;

  return finishPlay(next, state, ctx, rng, event, result, nextStart, isScrimmage || call.kind === 'kneel');
}

/** Run and pass snaps add to the drive's play count; nothing else does. */
const countsAsPlay = (outcome: PlayOutcome) => outcome === 'run' || outcome === 'scramble' || outcome === 'completion' || outcome === 'incompletion' || outcome === 'sack' || outcome === 'interception';

function scoreTouchdown(state: GameState, side: TeamSide, cal: SimContext['cal'], rng: Rng): { total: number; result: 'extraPoint' | 'twoPoint' | 'failed' | 'missed' } {
  const conversion = resolveConversion(cal, rng);
  const stats = state.stats[side];
  if (conversion.result === 'extraPoint' || conversion.result === 'missed') { stats.extraPointAttempts += 1; if (conversion.result === 'extraPoint') stats.extraPointsMade += 1; }
  else { stats.twoPointAttempts += 1; if (conversion.result === 'twoPoint') stats.twoPointsMade += 1; }
  const total = 6 + conversion.points;
  state.score[side] += total;
  return { total, result: conversion.result };
}

/** Seconds the snap consumed. Running clock plays use the real snap to snap times; a drive ending snap includes the kick and kickoff. */
function clockSeconds(ctx: SimContext, outcome: PlayOutcome, result: DriveResult | null, scored: boolean, tempo: Tempo, rng: Rng): number {
  const { cal, tuning } = ctx;
  if (outcome === 'kneel') return tuning.kneelSeconds;
  if (result !== null) return Math.max(1, Math.round(sampleQuantiles((scored ? cal.clock.driveEnd.score : cal.clock.driveEnd.other).q!, rng.next())));
  // Snap to snap times at the tempo in use: measured for normal play, two minute drills and late clock chewing.
  const clock = tempo === 'HURRY_UP' ? cal.clock.sameDriveHurryUp : tempo === 'CHEW_CLOCK' ? cal.clock.sameDriveChewClock : cal.clock.sameDrive;
  const table = {
    run: clock.run, scramble: clock.scramble, completion: clock.passComplete,
    incompletion: clock.passIncomplete, sack: clock.sack, interception: clock.passIncomplete,
    penalty: clock.passIncomplete
  }[outcome as 'run'] ?? clock.run;
  return Math.max(1, Math.round(sampleQuantiles(table.q!, rng.next())));
}

/** A snap that changes the spot but does not end the drive (a nullifying penalty). */
function finishNonDrive(next: GameState, prev: GameState, ctx: SimContext, rng: Rng, event: PlayEvent, outcome: PlayOutcome, tempo: Tempo) {
  const used = Math.min(prev.clock, clockSeconds(ctx, outcome, null, false, tempo, rng.fork('clock')));
  event.secondsUsed = used;
  next.clock = prev.clock - used;
  return finishPlay(next, prev, ctx, rng, event, null, null, false);
}

/** Ends the drive in the log when `result` is set, then handles the end of the quarter, half or game and the next kickoff. */
function finishPlay(next: GameState, prev: GameState, ctx: SimContext, rng: Rng, event: PlayEvent, result: DriveResult | null, nextStart: NextStart | null, _snap: boolean) {
  const { tuning } = ctx;
  const off = prev.possession;
  if (countsAsPlay(event.outcome)) next.drivePlays += 1;

  const endDrive = (driveResult: DriveResult) => {
    next.stats[off].drives += 1;
    next.stats[off].driveResults[driveResult] += 1;
    next.drivePlays = 0;
    event.driveResult = driveResult;
    if (prev.quarter === 5) {
      next.overtime.drivesEnded += 1;
      if (next.overtime.drivesEnded === 1) next.overtime.firstDriveTouchdown = driveResult === 'touchdown';
    }
  };

  let start: NextStart | null = nextStart;
  if (result !== null) {
    endDrive(result);
    if (prev.quarter === 5) {
      const first = next.overtime.drivesEnded === 1;
      const decided = first ? (result === 'touchdown' || result === 'oppTouchdown' || result === 'safety') : next.score.home !== next.score.away;
      if (decided) { next.final = true; return { state: next, event }; }
    }
  }

  // ----- End of period -----
  if (next.clock <= 0) {
    if (prev.quarter === 1 || prev.quarter === 3) {
      next.quarter = prev.quarter + 1;
      next.clock = tuning.quarterSeconds;
    } else if (prev.quarter === 2) {
      if (result === null) endDrive('endOfHalf');
      next.quarter = 3;
      next.clock = tuning.quarterSeconds;
      next.timeouts = { home: 3, away: 3 };
      start = { type: 'kickoff', receiver: other(prev.openingReceiver) };
    } else if (prev.quarter === 4) {
      if (result === null) endDrive('endOfHalf');
      if (next.score.home !== next.score.away) { next.final = true; return { state: next, event }; }
      next.quarter = 5;
      next.clock = tuning.overtimeSeconds;
      next.timeouts = { home: 2, away: 2 };
      start = { type: 'kickoff', receiver: rng.fork('overtimeToss').chance(0.5) ? 'home' : 'away' };
    } else {
      if (result === null) endDrive('endOfHalf');
      next.final = true; // overtime expired: the regular season allows a tie
      return { state: next, event };
    }
  }

  if (start) {
    if (start.type === 'kickoff') {
      next.possession = start.receiver;
      next.ballOn = kickoffStart(ctx.cal, rng.fork('kickoff'));
    } else {
      next.possession = start.team;
      next.ballOn = start.ballOn;
    }
    next.down = 1;
    next.distance = startingDistance(next.ballOn);
    next.drivePlays = 0;
  }
  return { state: next, event };
}

export interface GameResult { state: GameState; events: PlayEvent[] }

/** Plays a whole game with the CPU calling both sides. Same seed and context always produce the same game. */
export function simulateGame(seed: string | number, ctx: SimContext, options: { keepEvents?: boolean } = {}): GameResult {
  let state = createGame(seed, ctx);
  const events: PlayEvent[] = [];
  while (!state.final && state.playNumber < ctx.tuning.maxSnapsPerGame) {
    const step = stepGame(state, ctx);
    state = step.state;
    if (options.keepEvents) events.push(step.event);
  }
  return { state, events };
}
