/**
 * Plays one season fixture with the seeded match engine, both sides called by the CPU. The seed comes from the
 * season and the fixture id, so the same league state always produces the same score.
 */
import { SimCalibration } from '../simCalibration';
import { createSimContext, simulateGame } from '../sim';
import { SIM_TUNING, SimTuning, TeamUnits } from '../sim/tuning';
import { SeasonGame } from './types';
import { normalizeTeamCode } from './teamCodes';

export interface SimLeague {
  cal: SimCalibration;
  /** Unit ratings per team, keyed by normalized team code. */
  byTeam: Map<string, TeamUnits>;
  /** League mean the engine measures edges against. Also the stand in for a team with no roster. */
  average: TeamUnits;
  tuning?: SimTuning;
}

export interface FixtureScore { homeScore: number; awayScore: number }

const MAX_TIE_RETRIES = 6;

/** Simulates a fixture. Playoff games cannot end level: a tie is replayed with a fresh seed, then the home side wins. */
export function simulateFixture(game: SeasonGame, league: SimLeague, year: number): FixtureScore {
  const base = league.tuning ?? SIM_TUNING;
  // A neutral site gives neither side the home rating bonus.
  const tuning = game.neutral ? { ...base, homeFieldRatingBonus: 0 } : base;
  const unitsOf = (id: string) => league.byTeam.get(normalizeTeamCode(id)) ?? league.average;
  const ctx = createSimContext({
    cal: league.cal, home: { id: game.homeId, units: unitsOf(game.homeId) }, away: { id: game.awayId, units: unitsOf(game.awayId) },
    leagueAverage: league.average, tuning
  });
  const mustHaveWinner = game.kind !== 'regular';
  for (let attempt = 0; attempt <= (mustHaveWinner ? MAX_TIE_RETRIES : 0); attempt++) {
    const { state } = simulateGame(`season/${year}/${game.id}${attempt ? `/retry${attempt}` : ''}`, ctx);
    const { home, away } = state.score;
    if (!mustHaveWinner || home !== away) return { homeScore: home, awayScore: away };
  }
  // Six level replays in a row is vanishingly unlikely; settle it for the home side with a one point margin.
  const { state } = simulateGame(`season/${year}/${game.id}`, ctx);
  return { homeScore: Math.max(state.score.home, state.score.away) + 1, awayScore: Math.min(state.score.home, state.score.away) };
}
