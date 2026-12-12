import { Router } from 'express';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { rateLimit } from '../middleware/security';
import { activeRosterRows, createNflverseClient, NFLVERSE_PATHS, NflverseClient, resolveLatestRosterSeason } from '../providers/nflverse';

/** Reads nflverse settings from the environment. See .env.example. */
export function readNflverseEnv(env: NodeJS.ProcessEnv = process.env) {
  const season = Number(env.NFLVERSE_SEASON);
  const ttl = Number(env.NFLVERSE_CACHE_TTL_HOURS);
  return {
    season: Number.isInteger(season) && season >= 1999 ? season : undefined,
    cacheTtlHours: Number.isFinite(ttl) && ttl > 0 ? ttl : 24,
    cacheDir: env.NFLVERSE_CACHE_DIR || path.join(process.cwd(), '.cache', 'nflverse'),
    calibrationFile: env.SIM_CALIBRATION_FILE || path.join(process.cwd(), 'data', 'snapshots', 'sim-calibration.json')
  };
}

/** A season is accepted only as a plain year in the range nflverse covers, so it can never shape a path. */
export function parseSeason(value: unknown, maxSeason: number): number | null {
  const season = Number(value);
  return Number.isInteger(season) && season >= 1999 && season <= maxSeason ? season : null;
}

/** nflverse data routes. Mounted at /api/nflverse. Server side only: no browser CORS or GitHub rate limit exposure. */
export function createNflverseRouter(client?: NflverseClient, env: NodeJS.ProcessEnv = process.env, now: () => Date = () => new Date()) {
  const settings = readNflverseEnv(env);
  const nflverse = client ?? createNflverseClient({ cacheDir: settings.cacheDir, ttlHours: settings.cacheTtlHours });
  const router = Router();
  router.use(rateLimit({ windowMs: 60_000, max: 60 }));

  const fail = (res: any, err: unknown) => {
    console.error('[nflverse]', err);
    res.status(502).json({ success: false, error: 'nflverse data unavailable' });
  };

  router.get('/status', (_req, res) => {
    res.json({ success: true, configuredSeason: settings.season ?? null, cacheTtlHours: settings.cacheTtlHours, calibrationAvailable: existsSync(settings.calibrationFile) });
  });

  router.get('/teams', async (_req, res) => {
    try {
      const rows = await nflverse.fetchCsv(NFLVERSE_PATHS.teams());
      if (!rows) return res.status(404).json({ success: false, error: 'Teams file not found' });
      res.json({ success: true, teams: rows });
    } catch (err) { fail(res, err); }
  });

  // Active roster for one season. With no ?season: NFLVERSE_SEASON, else the newest season that has a file.
  router.get('/rosters', async (req, res) => {
    try {
      const maxSeason = now().getUTCFullYear() + 1;
      let season: number | null | undefined;
      if (req.query.season !== undefined) {
        season = parseSeason(req.query.season, maxSeason);
        if (!season) return res.status(400).json({ success: false, error: 'Invalid season' });
      } else {
        season = settings.season ?? (await resolveLatestRosterSeason(nflverse, now().getUTCFullYear()));
      }
      const rows = season ? await nflverse.fetchCsv(NFLVERSE_PATHS.rosters(season)) : null;
      if (!season || !rows) return res.status(404).json({ success: false, error: 'No roster file for that season' });
      res.json({ success: true, season, players: activeRosterRows(rows) });
    } catch (err) { fail(res, err); }
  });

  router.get('/schedules', async (req, res) => {
    try {
      const season = parseSeason(req.query.season, now().getUTCFullYear() + 1);
      if (!season) return res.status(400).json({ success: false, error: 'Invalid season' });
      const rows = await nflverse.fetchCsv(NFLVERSE_PATHS.schedules());
      if (!rows) return res.status(404).json({ success: false, error: 'Schedule file not found' });
      res.json({ success: true, season, games: rows.filter(row => row.season === String(season)) });
    } catch (err) { fail(res, err); }
  });

  // Committed sim calibration snapshot built by scripts/etl/pbp_calibration.py.
  router.get('/calibration', (_req, res) => {
    try {
      res.type('json').send(readFileSync(settings.calibrationFile, 'utf8'));
    } catch {
      res.status(404).json({ success: false, error: 'No calibration snapshot. Run npm run calibration:build' });
    }
  });

  return router;
}
