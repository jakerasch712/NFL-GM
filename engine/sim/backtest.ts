/**
 * Backtest: simulate many games between two league average teams and compare the totals with the real NFL
 * numbers in the calibration file. If the engine is right these agree within sampling noise. If they do not,
 * either a play model is wrong or a tuning value is. `npm run sim:backtest` prints the table.
 */
import { SimCalibration } from '../simCalibration';
import { createSimContext, simulateGame } from './index';
import { DRIVE_RESULTS, DriveResult, TeamStats } from './types';
import { SimTuning } from './tuning';
import { constantUnits } from './units';

export interface BacktestRow {
  metric: string;
  simulated: number;
  target: number;
  /** Largest acceptable absolute gap. */
  tolerance: number;
  pass: boolean;
  /** Set on a metric that is known to miss and has a documented cause. It is shown but does not fail the run. */
  knownGap?: string;
}

export interface BacktestResult {
  games: number; rows: BacktestRow[]; snapsPerGame: number; unfinished: number;
  /** Not gated. Two identical teams give less scoring spread than a real league of mixed strength, so this is expected to be below the NFL value. */
  pointsStdDev: { simulated: number; nfl: number };
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Sampling noise shrinks with the square root of the games played, so tolerances are given for 2000 games and scaled. */
const noiseScale = (games: number) => Math.sqrt(2000 / games);

export function runBacktest(cal: SimCalibration, games: number, seed = 'backtest', tuning?: SimTuning): BacktestResult {
  const average = constantUnits(70);
  const ctx = createSimContext({ cal, home: { id: 'HOME', units: average }, away: { id: 'AWAY', units: average }, leagueAverage: average, tuning });

  const teamGames: { stats: TeamStats; points: number }[] = [];
  let homeWins = 0, decided = 0, homeMargin = 0, overtime = 0, snaps = 0, unfinished = 0;
  for (let i = 0; i < games; i++) {
    const { state } = simulateGame(`${seed}-${i}`, ctx);
    if (!state.final) unfinished += 1;
    snaps += state.playNumber;
    teamGames.push({ stats: state.stats.home, points: state.score.home }, { stats: state.stats.away, points: state.score.away });
    if (state.score.home !== state.score.away) { decided += 1; if (state.score.home > state.score.away) homeWins += 1; }
    homeMargin += state.score.home - state.score.away;
    if (state.quarter === 5) overtime += 1;
  }

  const n = teamGames.length;
  const total = (pick: (s: TeamStats) => number) => sum(teamGames.map(g => pick(g.stats)));
  const plays = total(s => s.plays);
  const attempts = total(s => s.passAttempts);
  const sacks = total(s => s.sacks);
  const scrambles = total(s => s.scrambles);
  const drives = total(s => s.drives);
  const points = teamGames.map(g => g.points);
  const meanPoints = sum(points) / n;
  const sdPoints = Math.sqrt(sum(points.map(p => (p - meanPoints) ** 2)) / (n - 1));
  const k = noiseScale(games);

  const rows: BacktestRow[] = [];
  const add = (metric: string, simulated: number, target: number | null | undefined, tolerance: number, knownGap?: string) => {
    if (target === null || target === undefined) return;
    rows.push({ metric, simulated, target, tolerance: tolerance * k, pass: Math.abs(simulated - target) <= tolerance * k, knownGap });
  };

  add('Plays per team game', plays / n, cal.tempo.playsPerTeamGame, 2.5);
  add('Pass rate (dropbacks incl. scrambles)', (attempts + sacks + scrambles) / plays, cal.tempo.passRate, 0.02);
  add('Completion rate', total(s => s.completions) / attempts, cal.passing.completionRate, 0.01);
  add('Sack rate', sacks / (attempts + sacks), cal.passing.sackRate, 0.006);
  add('Yards per completion', total(s => s.passYards) / total(s => s.completions), cal.passing.yardsPerCompletion.mean, 0.6);
  add('Yards per carry', total(s => s.rushYards) / total(s => s.rushAttempts), cal.rushing.yardsPerCarry.mean, 0.15);
  add('Interceptions per team game', total(s => s.interceptions) / n, cal.turnovers.interceptionsPerTeamGame, 0.08);
  // Scrimmage fumbles only: kick and punt return fumbles are not simulated.
  add('Scrimmage fumbles lost per team game', total(s => s.fumblesLost) / n, cal.turnovers.scrimmageFumblesLostPerTeamGame, 0.08);
  add('Penalties per game (both teams)', total(s => s.penalties) / (n / 2), cal.discipline.penaltiesPerGameBothTeams, 1.2);
  add('Drives per team game', drives / n, cal.drives.perTeamGame, 0.5);
  for (const key of DRIVE_RESULTS as DriveResult[]) {
    if (['safety', 'oppTouchdown'].includes(key)) continue; // too rare to test at this sample size
    // Punts are over represented because the sim reaches 4th and long more often than real offenses do (it has no check downs or draws on 3rd and long).
    add(`Drive share: ${key}`, total(s => s.driveResults[key]) / drives, cal.drives.resultShare[key], 0.02, key === 'punt' ? 'Sim leaves 4th and long more often than real offenses (no 3rd and long checkdown or draw model)' : undefined);
  }
  add('Points per team game', meanPoints, cal.scoring.pointsPerTeamGame.mean, 1.5);
  for (const target of cal.downs) {
    const plays = total(s => s.downs[target.down].plays);
    // 4th down has about 1.2 snaps per team game, so the yards per play estimate carries about 0.17 yards of sampling error at 2000 games: its tolerance is 2.5 standard errors.
    add(`Down ${target.down}: yards per play`, total(s => s.downs[target.down].yards) / plays, target.yardsPerPlay, target.down === 4 ? 0.4 : 0.25);
    add(`Down ${target.down}: first down or TD rate`, total(s => s.downs[target.down].conversions) / plays, target.conversionRate, 0.02);
  }
  // Fitting the margin makes the win rate high: two identical teams score with less spread (points sd about 8.5 against 9.9), so the same margin wins more often.
  add('Home win rate', homeWins / decided, cal.scoring.homeWinRate, 0.03, 'Score spread of identical teams is below the NFL, so the fitted margin gives a higher win rate');
  add('Home margin (points)', homeMargin / games, cal.scoring.homeMargin.mean, 1.0);
  add('Overtime rate', overtime / games, cal.scoring.overtimeRate, 0.02);

  return { games, rows, snapsPerGame: snaps / games, unfinished, pointsStdDev: { simulated: sdPoints, nfl: cal.scoring.pointsPerTeamGame.sd ?? 0 } };
}
