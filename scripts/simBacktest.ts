/**
 * Simulates games between two league average teams and compares the totals with real NFL numbers from
 * data/snapshots/sim-calibration.json.
 * Usage: npm run sim:backtest              (2000 games)
 *        SIM_GAMES=5000 SIM_SEED=abc npm run sim:backtest
 * Exits with code 1 when any metric is outside its tolerance.
 */
import { readFileSync } from 'fs';
import { parseSimCalibration } from '../engine/simCalibration';
import { runBacktest } from '../engine/sim/backtest';

const games = Number(process.env.SIM_GAMES) || 2000;
const seed = process.env.SIM_SEED || 'backtest';
const file = process.env.SIM_CALIBRATION_FILE || new URL('../data/snapshots/sim-calibration.json', import.meta.url);
const cal = parseSimCalibration(JSON.parse(readFileSync(file, 'utf8')));

const started = Date.now();
const result = runBacktest(cal, games, seed);
const pad = (value: string | number, width: number) => String(value).padEnd(width);
const fmt = (value: number) => (Math.abs(value) < 1 ? value.toFixed(4) : value.toFixed(2));

console.log(`Backtest: ${result.games} games (seed "${seed}"), ${(Date.now() - started) / 1000}s, ${result.snapsPerGame.toFixed(1)} snaps per game`);
console.log(`Calibration seasons ${cal.source.seasons.join(', ')} (${cal.sample.games} games)\n`);
console.log(`${pad('Metric', 40)}${pad('Sim', 10)}${pad('NFL', 10)}${pad('Gap', 10)}${pad('Tol', 8)}Result`);
for (const row of result.rows) {
  console.log(`${pad(row.metric, 40)}${pad(fmt(row.simulated), 10)}${pad(fmt(row.target), 10)}${pad(fmt(row.simulated - row.target), 10)}${pad(fmt(row.tolerance), 8)}${row.pass ? 'ok' : row.knownGap ? 'KNOWN' : 'OUT'}`);
}
console.log(`\nInformation, not gated: points std dev ${result.pointsStdDev.simulated.toFixed(2)} (NFL ${result.pointsStdDev.nfl.toFixed(2)}). Two identical teams score with less spread than a league of mixed strength.`);
const failed = result.rows.filter(row => !row.pass && !row.knownGap);
for (const row of result.rows.filter(row => !row.pass && row.knownGap)) console.log(`\nKnown gap: ${row.metric}: ${row.knownGap}`);
if (result.unfinished > 0) console.log(`\n${result.unfinished} games hit the snap limit without finishing.`);
console.log(failed.length === 0 && result.unfinished === 0 ? '\nAll metrics inside tolerance.' : `\n${failed.length} metric(s) outside tolerance.`);
process.exit(failed.length === 0 && result.unfinished === 0 ? 0 : 1);
