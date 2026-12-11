import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { activeRosterRows, createNflverseClient, NFLVERSE_PATHS, resolveLatestRosterSeason } from '../server/providers/nflverse';
import { parseSeason, readNflverseEnv } from '../server/routes/nflverse';
import { ageOnSeasonStart, normalizeTeamAbbr, placeholderOverall } from '../services/nflverseService';
import {
  airYardsBucket, CalibrationError, distBucket, fieldBucket, fieldGoalBucket, fieldGoalMakeRate,
  fourthDownConversionRate, fourthDownGoRate, neutralPassRate, parseSimCalibration
} from '../engine/simCalibration';

const ROSTER_CSV = [
  'gsis_id,pfr_id,full_name,position,team,birth_date,jersey_number,height,weight,college,years_exp,status,espn_id',
  '00-1,P1,Active One,QB,ATL,1999-01-15,7,75,220,State,3,ACT,111',
  '00-2,P2,Cut Two,WR,ATL,2000-01-01,8,72,200,State,1,CUT,222',
  ',P3,No Id,TE,ATL,2000-01-01,9,76,250,State,1,ACT,333'
].join('\n');

const tmp = () => mkdtempSync(path.join(tmpdir(), 'nflverse-'));
const respond = (body: string, status = 200) => new Response(body, { status });

// ---------- provider ----------

test('client downloads once, then serves from cache inside the ttl', async () => {
  let calls = 0;
  const client = createNflverseClient({ cacheDir: tmp(), ttlHours: 24, fetchImpl: (async () => { calls++; return respond(ROSTER_CSV); }) as typeof fetch });
  assert.equal((await client.fetchCsv('rosters/roster_2025.csv'))!.length, 3);
  await client.fetchCsv('rosters/roster_2025.csv');
  assert.equal(calls, 1);
});

test('client refetches after the ttl and serves the stale file when the refetch fails', async () => {
  const dir = tmp();
  let mode: 'ok' | 'down' = 'ok';
  const fetchImpl = (async () => (mode === 'ok' ? respond(ROSTER_CSV) : Promise.reject(new Error('network down')))) as typeof fetch;
  const client = createNflverseClient({ cacheDir: dir, ttlHours: 1, fetchImpl });
  await client.fetchCsv('rosters/roster_2025.csv');
  const file = path.join(dir, readdirSync(dir)[0]);
  const old = new Date(Date.now() - 5 * 3_600_000);
  utimesSync(file, old, old);
  mode = 'down';
  assert.equal((await client.fetchCsv('rosters/roster_2025.csv'))!.length, 3);
});

test('client throws when there is no cache and the download fails, and returns null on 404', async () => {
  const down = createNflverseClient({ cacheDir: tmp(), ttlHours: 1, fetchImpl: (async () => Promise.reject(new Error('boom'))) as typeof fetch });
  await assert.rejects(down.fetchCsv('teams/teams_colors_logos.csv'), /unavailable/);
  const missing = createNflverseClient({ cacheDir: tmp(), ttlHours: 1, fetchImpl: (async () => respond('', 404)) as typeof fetch });
  assert.equal(await missing.fetchCsv('rosters/roster_2099.csv'), null);
});

test('latest roster season walks back from the start year until a file exists', async () => {
  const have = new Set([NFLVERSE_PATHS.rosters(2025)]);
  const client = createNflverseClient({
    cacheDir: tmp(), ttlHours: 1,
    fetchImpl: (async (url: string) => (have.has(url.replace(/^.*download\//, '')) ? respond(ROSTER_CSV) : respond('', 404))) as typeof fetch
  });
  assert.equal(await resolveLatestRosterSeason(client, 2027), 2025);
  assert.equal(await resolveLatestRosterSeason(client, 2030), null); // only looks back 3 seasons
});

test('active roster keeps only ACT rows with an id and drops unused columns', () => {
  const rows = activeRosterRows([
    { gsis_id: '00-1', full_name: 'A', status: 'ACT', espn_id: '1' }, { gsis_id: '00-2', full_name: 'B', status: 'CUT' }, { gsis_id: '', full_name: 'C', status: 'ACT' }
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].full_name, 'A');
  assert.ok(!('espn_id' in rows[0]));
});

test('season parameter is a plain year in range and the env season is validated', () => {
  assert.equal(parseSeason('2025', 2027), 2025);
  for (const bad of ['../../etc/passwd', '2025.5', '1998', '2099', '', undefined, 'abc']) assert.equal(parseSeason(bad, 2027), null);
  assert.equal(readNflverseEnv({ NFLVERSE_SEASON: '2025' } as any).season, 2025);
  assert.equal(readNflverseEnv({ NFLVERSE_SEASON: 'x' } as any).season, undefined);
  assert.equal(readNflverseEnv({} as any).cacheTtlHours, 24);
});

// ---------- client mapping ----------

test('age counts whole years on 1 September of the season', () => {
  assert.equal(ageOnSeasonStart('1999-09-01', 2025), 26);
  assert.equal(ageOnSeasonStart('1999-09-02', 2025), 25);
  assert.equal(ageOnSeasonStart('', 2025), 25);
});

test('every team code in the nflverse roster file maps to a game team, including LA for the Rams', () => {
  assert.equal(normalizeTeamAbbr('LA'), 'LAR');
  assert.equal(normalizeTeamAbbr('LAC'), 'LAC');
  assert.equal(normalizeTeamAbbr('JAC'), 'JAX');
  assert.equal(normalizeTeamAbbr(''), 'FA');
});

test('placeholder overall is stable per player and stays in 70 to 94', () => {
  assert.equal(placeholderOverall('00-0034857'), placeholderOverall('00-0034857'));
  for (let i = 0; i < 500; i++) {
    const value = placeholderOverall(`00-${i}`);
    assert.ok(value >= 70 && value <= 94);
  }
});

// ---------- sim calibration ----------

const snapshot = JSON.parse(readFileSync(new URL('../data/snapshots/sim-calibration.json', import.meta.url), 'utf8'));

test('committed calibration snapshot passes validation', () => {
  const cal = parseSimCalibration(snapshot);
  assert.ok(cal.sample.games >= 500);
});

test('calibration values stay inside the plausible NFL range (guards against a bad rebuild)', () => {
  const cal = parseSimCalibration(snapshot);
  const within = (value: number, low: number, high: number, label: string) => assert.ok(value >= low && value <= high, `${label} ${value} outside ${low} to ${high}`);
  within(cal.passing.completionRate, 0.6, 0.7, 'completion rate');
  within(cal.passing.sackRate, 0.05, 0.085, 'sack rate');
  within(cal.rushing.yardsPerCarry.mean!, 3.8, 4.8, 'yards per carry');
  within(cal.tempo.passRate, 0.5, 0.65, 'pass rate');
  within(cal.scoring.pointsPerTeamGame.mean!, 18, 27, 'points per team game');
  within(cal.scoring.homeWinRate, 0.5, 0.6, 'home win rate');
  within(cal.kicking.extraPoint.makeRate, 0.9, 1, 'extra point rate');
});

test('validation rejects a wrong schema version and an out of range rate', () => {
  assert.throws(() => parseSimCalibration({ ...snapshot, schemaVersion: 2 }), CalibrationError);
  assert.throws(() => parseSimCalibration({ ...snapshot, passing: { ...snapshot.passing, sackRate: 1.5 } }), /passing.sackRate/);
  assert.throws(() => parseSimCalibration(null), CalibrationError);
});

test('buckets agree with the labels the ETL writes', () => {
  const cal = parseSimCalibration(snapshot);
  for (const yards of [1, 2, 3, 4, 5, 7, 8, 10, 11, 30]) assert.ok(cal.buckets.dist.includes(distBucket(yards)));
  for (const yards of [1, 19, 20, 39, 40, 59, 60, 99]) assert.ok(cal.buckets.field.includes(fieldBucket(yards)));
  for (const yards of [-5, 0, 4, 5, 9, 10, 14, 15, 19, 20, 50]) assert.ok(cal.buckets.air.includes(airYardsBucket(yards)));
  for (const yards of [18, 29, 30, 39, 40, 49, 50, 54, 55, 66]) assert.ok(cal.buckets.fieldGoal.includes(fieldGoalBucket(yards)));
});

test('lookups return sensible values and fall back when a cell is thin', () => {
  const cal = parseSimCalibration(snapshot);
  assert.ok(neutralPassRate(cal, 3, 9) > 0.85);          // 3rd and long is a pass
  assert.ok(neutralPassRate(cal, 1, 10) < 0.6);          // 1st and 10 is balanced
  assert.equal(neutralPassRate(cal, 4, 20), cal.tempo.passRate); // thin cell falls back to the league rate
  assert.ok(fieldGoalMakeRate(cal, 25) > fieldGoalMakeRate(cal, 52));
  assert.ok(fieldGoalMakeRate(cal, 52) > fieldGoalMakeRate(cal, 60));
  assert.ok(fourthDownGoRate(cal, 1, 45)! > fourthDownGoRate(cal, 8, 45)!);
  assert.ok(fourthDownConversionRate(cal, 1)! > fourthDownConversionRate(cal, 10)!);
});
