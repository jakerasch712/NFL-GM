import { promises as fs } from 'fs';
import path from 'path';
import Papa from 'papaparse';

/** nflverse publishes every dataset as a release asset under this base. No key needed. */
export const NFLVERSE_BASE = 'https://github.com/nflverse/nflverse-data/releases/download';

export type CsvRow = Record<string, string>;

export interface NflverseClientOptions {
  cacheDir: string;
  /** Hours before a cached file is refetched. Past this age the file is still served if the refetch fails. */
  ttlHours: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export class NflverseError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

/** Release asset paths. Fixed templates: callers never supply a path, only a validated season. */
export const NFLVERSE_PATHS = {
  teams: () => 'teams/teams_colors_logos.csv',
  rosters: (season: number) => `rosters/roster_${season}.csv`,
  // One file with every game since 1999 (the per season schedules_<year>.csv files do not exist).
  schedules: () => 'schedules/games.csv'
};

export function createNflverseClient(options: NflverseClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const ttlMs = options.ttlHours * 3_600_000;
  const fileFor = (asset: string) => path.join(options.cacheDir, asset.replace(/[^a-z0-9._-]/gi, '_'));

  async function readCache(file: string): Promise<{ text: string; ageMs: number } | null> {
    try {
      const [text, stat] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
      return { text, ageMs: now() - stat.mtimeMs };
    } catch {
      return null;
    }
  }

  /** Fresh cache, else download, else stale cache. Returns null on a 404 (the file does not exist yet). */
  async function fetchText(asset: string): Promise<string | null> {
    const file = fileFor(asset);
    const cached = await readCache(file);
    if (cached && cached.ageMs < ttlMs) return cached.text;
    try {
      const res = await fetchImpl(`${NFLVERSE_BASE}/${asset}`, { signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 404) return null;
      if (!res.ok) throw new NflverseError(`nflverse ${asset} returned ${res.status}`, res.status);
      const text = await res.text();
      await fs.mkdir(options.cacheDir, { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temp, text);
      await fs.rename(temp, file); // atomic replace
      return text;
    } catch (err) {
      if (cached) return cached.text; // stale beats nothing
      throw err instanceof NflverseError ? err : new NflverseError(`nflverse ${asset} unavailable: ${(err as Error).message}`);
    }
  }

  async function fetchCsv(asset: string): Promise<CsvRow[] | null> {
    const text = await fetchText(asset);
    if (text === null) return null;
    return Papa.parse<CsvRow>(text, { header: true, skipEmptyLines: true }).data;
  }

  return { fetchText, fetchCsv };
}

export type NflverseClient = ReturnType<typeof createNflverseClient>;

/**
 * The newest season that has a roster file, trying `start` then earlier seasons.
 * Starts at the calendar year, so it follows the real league without a code change.
 */
export async function resolveLatestRosterSeason(client: NflverseClient, start: number, lookback = 3): Promise<number | null> {
  for (let season = start; season > start - lookback; season--) {
    if (await client.fetchCsv(NFLVERSE_PATHS.rosters(season))) return season;
  }
  return null;
}

/** Columns the game uses from a roster row. Everything else is dropped to keep the payload small. */
export const ROSTER_COLUMNS = ['gsis_id', 'pfr_id', 'full_name', 'position', 'team', 'birth_date', 'jersey_number', 'height', 'weight', 'college', 'years_exp', 'status'] as const;

/** Active roster only. The file also lists cut, retired, inactive and developmental rows. */
export function activeRosterRows(rows: CsvRow[]): CsvRow[] {
  return rows
    .filter(row => row.status === 'ACT' && row.gsis_id && row.full_name)
    .map(row => Object.fromEntries(ROSTER_COLUMNS.map(column => [column, row[column] ?? ''])));
}
