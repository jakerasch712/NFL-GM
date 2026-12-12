import { Team, ScheduleMatch, Player, Position, PlayerPersonality } from '../types';

/** All nflverse data comes through the game server (/api/nflverse), which caches the release files. */
const API = '/api/nflverse';

export interface NFLVerseTeam {
  team_abbr: string;
  team_name: string;
  team_id: string;
  team_nick: string;
  team_conf: string;
  team_division: string;
  team_color: string;
  team_color2: string;
  team_logo_wikipedia: string;
  team_logo_espn: string;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
  return response.json() as Promise<T>;
}

export const nflverseService = {
  async fetchTeams(): Promise<NFLVerseTeam[]> {
    try {
      return (await getJson<{ teams: NFLVerseTeam[] }>(`${API}/teams`)).teams;
    } catch {
      console.warn('NFLverse teams unavailable, using local TEAMS_DB default.');
      return [];
    }
  },

  /** Games of one real season. Rows keep the nflverse column names (home_team, away_team, week, ...). */
  async fetchSchedules(year: number): Promise<any[]> {
    try {
      return (await getJson<{ games: any[] }>(`${API}/schedules?season=${year}`)).games;
    } catch {
      console.warn(`NFLverse schedule for ${year} unavailable, using local default.`);
      return [];
    }
  },

  /**
   * Active roster players. With no year the server picks the newest season that has a roster file
   * (or NFLVERSE_SEASON), so the game follows the real league instead of a pinned year.
   */
  async fetchRosters(year?: number): Promise<any[]> {
    try {
      const query = year ? `?season=${year}` : '';
      const data = await getJson<{ season: number; players: Record<string, string>[] }>(`${API}/rosters${query}`);
      return parseRosters(data.players, data.season);
    } catch {
      console.warn('NFLverse rosters unavailable, using local MOCK_PLAYERS default.');
      return [];
    }
  },

  async fetchLiveSearchRoster(teamName?: string, query?: string): Promise<{ players: any[]; sources: any[] }> {
    try {
      const res = await fetch('/api/rosters/live-search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teamName, query })
      });
      if (!res.ok) throw new Error('Live roster search request failed');
      const data = await res.json();
      
      const formattedPlayers = (data.players || []).map((p: any) => ({
        id: `live_${p.name.replace(/\s+/g, '_').toLowerCase()}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        name: p.name,
        position: normalizePosition(p.position),
        age: p.age || 26,
        overall: p.overall || 80,
        schemeOvr: p.overall || 80,
        morale: 85,
        fatigue: 100,
        archetype: 'Standard',
        personality: 'Normal' as PlayerPersonality,
        scheme: 'Balanced',
        developmentTrait: p.overall >= 90 ? 'X-Factor' : p.overall >= 84 ? 'Superstar' : p.overall >= 78 ? 'Star' : 'Normal',
        potential: p.overall >= 88 ? 'S' : p.overall >= 82 ? 'A' : 'B',
        stats: { gamesPlayed: 17, yards: 0, touchdowns: 0 },
        contract: {
          years: 2,
          salary: Math.max(1, Math.round((p.overall - 65) * 0.7)),
          bonus: 1,
          guaranteed: Math.max(1, Math.round((p.overall - 65) * 0.7)),
          yearsLeft: 2,
          totalValue: Math.max(2, Math.round((p.overall - 65) * 1.4)),
          capHit: Math.max(1, Math.round((p.overall - 65) * 0.7)),
          deadCap: 0,
          voidYears: 0,
          startYear: 2026,
          totalLength: 2
        },
        teamId: p.teamAbbr || 'KC',
        depth: p.depth || 1,
        notes: p.notes
      }));

      return { players: formattedPlayers, sources: data.sources || [] };
    } catch (err) {
      console.warn('Error fetching live search roster:', err);
      return { players: [], sources: [] };
    }
  }
};

function normalizePosition(pos: string): Position {
  const p = (pos || '').toUpperCase().trim();
  if (['QB'].includes(p)) return Position.QB;
  if (['RB', 'FB', 'HB'].includes(p)) return Position.RB;
  if (['WR'].includes(p)) return Position.WR;
  if (['TE'].includes(p)) return Position.TE;
  if (['OL', 'OT', 'OG', 'C', 'LT', 'RT', 'LG', 'RG', 'T', 'G', 'LS'].includes(p)) return Position.OL;
  if (['DL', 'DE', 'DT', 'NT'].includes(p)) return Position.DL;
  if (['LB', 'OLB', 'ILB', 'MLB'].includes(p)) return Position.LB;
  if (['CB'].includes(p)) return Position.CB;
  if (['S', 'FS', 'SS', 'DB'].includes(p)) return Position.S;
  if (['K', 'P', 'PK'].includes(p)) return Position.K;
  return Position.WR; // fallback
}

/** Maps nflverse and legacy codes to game team IDs. nflverse uses LA for the Rams. */
export function normalizeTeamAbbr(abbr: string): string {
  if (!abbr) return 'FA';
  const a = abbr.toUpperCase().trim();
  if (['JAC', 'JAX'].includes(a)) return 'JAX';
  if (['WSH', 'WAS'].includes(a)) return 'WAS';
  if (['KCC', 'KC'].includes(a)) return 'KC';
  if (['SFO', 'SF'].includes(a)) return 'SF';
  if (['LVR', 'LV', 'RAI'].includes(a)) return 'LV';
  if (['TBB', 'TB'].includes(a)) return 'TB';
  if (['GNB', 'GB'].includes(a)) return 'GB';
  if (['NOR', 'NO'].includes(a)) return 'NO';
  if (['NEP', 'NE'].includes(a)) return 'NE';
  if (['SDR', 'LAC', 'SD'].includes(a)) return 'LAC';
  if (['LA', 'STL', 'LAR', 'RAM'].includes(a)) return 'LAR';
  return a;
}

/** Whole years between a birth date and 1 September of the season (the usual start of the NFL year). */
export function ageOnSeasonStart(birthDate: string, season: number): number {
  const born = new Date(birthDate);
  if (Number.isNaN(born.getTime())) return 25;
  const ref = new Date(Date.UTC(season, 8, 1));
  let age = ref.getUTCFullYear() - born.getUTCFullYear();
  if (ref.getUTCMonth() < born.getUTCMonth() || (ref.getUTCMonth() === born.getUTCMonth() && ref.getUTCDate() < born.getUTCDate())) age--;
  return age;
}

/**
 * Stand in overall (70 to 94) for players with no live rating. Derived from the player ID, so the same
 * player gets the same value on every launch. The roster pipeline replaces it with a production based rating.
 */
export function placeholderOverall(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return 70 + ((hash >>> 0) % 25);
}

function parseRosters(rows: Record<string, string>[], season: number): any[] {
  return rows.map(p => ({
    id: p.gsis_id,
    gsisId: p.gsis_id,
    name: p.full_name,
    position: normalizePosition(p.position),
    age: ageOnSeasonStart(p.birth_date, season),
    overall: placeholderOverall(p.gsis_id),
    schemeOvr: 70,
    morale: 80,
    fatigue: 100,
    archetype: 'Standard',
    personality: 'Normal',
    scheme: 'Balanced',
    developmentTrait: 'Normal',
    potential: 'Normal',
    stats: {},
    contract: { years: 1, salary: 1, bonus: 0, guaranteed: 0, yearsLeft: 1, totalValue: 1, capHit: 1, deadCap: 0, voidYears: 0, startYear: 2026, totalLength: 1 },
    teamId: normalizeTeamAbbr(p.team)
  }));
}
