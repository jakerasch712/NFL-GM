/**
 * Draft class generation and the step from prospect to player.
 *
 * Talent is read from the league's own rating scale: the best prospect is as good as a high percentile starter
 * at his position today, the 224th as good as a low percentile one. So a class fits whatever the roster data
 * looks like (full nflverse rosters or the small offline set) and does not drift the scale over the years.
 */
import { DraftProspect, Player, PlayerPersonality, Region } from '../../types';
import { clamp, createRng } from '../sim/rng';
import { Contract } from '../../types';
import { FIRST_NAMES, HIDDEN_TRAITS, LAST_NAMES, SCHOOLS, SUFFIXES, TRAITS } from './names';
import { OFFSEASON_TUNING as T, Pos, POSITIONS } from './tuning';
import { gaussian } from './util';

type Quantile = (pos: Pos, percentile: number) => number;

const COMBINE: Record<Pos, { forty: number; bench: number; vertical: number; broad: number }> = {
  QB: { forty: 4.8, bench: 16, vertical: 32, broad: 112 }, RB: { forty: 4.55, bench: 20, vertical: 35, broad: 120 }, WR: { forty: 4.5, bench: 14, vertical: 36, broad: 122 },
  TE: { forty: 4.75, bench: 22, vertical: 33, broad: 115 }, OL: { forty: 5.2, bench: 28, vertical: 28, broad: 104 }, DL: { forty: 4.95, bench: 28, vertical: 31, broad: 112 },
  LB: { forty: 4.7, bench: 24, vertical: 34, broad: 118 }, CB: { forty: 4.48, bench: 14, vertical: 37, broad: 124 }, S: { forty: 4.55, bench: 17, vertical: 36, broad: 122 },
  K: { forty: 5.0, bench: 10, vertical: 30, broad: 108 }
};

const REGION: Record<string, Region> = { West: Region.WEST, Midwest: Region.MIDWEST, South: Region.SOUTH, Northeast: Region.NORTHEAST };

/** Percentile of the position the prospect at draft rank `rank` is as good as. Linear from the top pick to the last pick of round 7. */
export function rookiePercentile(rank: number): number {
  const last = T.draftRounds * T.picksPerRound;
  if (rank <= last) return T.rookiePercentileTop - (T.rookiePercentileTop - T.rookiePercentileLast) * (rank - 1) / (last - 1);
  return Math.max(0.05, T.rookiePercentileLast - 0.002 * (rank - last));
}

const potentialFor = (g: number): DraftProspect['potential'] => (g > 1.9 ? 'S' : g > 1.0 ? 'A' : g > 0.2 ? 'B' : g > -0.8 ? 'C' : 'D');

/** Prospects for the draft of `draftYear`. Deterministic for a year and a league. */
export function generateDraftClass(draftYear: number, quantile: Quantile, existingIds: Set<string> = new Set(), count: number = T.classSize): DraftProspect[] {
  const rng = createRng(`offseason/${draftYear}/class`);
  const scale = count / T.classSize;
  const slots: Pos[] = [];
  for (const pos of POSITIONS) for (let i = 0; i < Math.round(T.classMix[pos] * scale); i++) slots.push(pos);
  for (let i = 0; i < T.classKickers; i++) slots.push('K');

  // Latent talent decides the order of the class; a second independent draw decides upside.
  const latent = slots.map((pos, i) => ({ pos, i, q: gaussian(rng), g: gaussian(rng) })).sort((a, b) => b.q - a.q);
  const usedNames = new Set<string>();
  const out: DraftProspect[] = [];
  latent.forEach((entry, idx) => {
    const rank = idx + 1;
    const r = rng.fork(`p${entry.i}`);
    let name = '';
    for (let tries = 0; tries < 20 && (!name || usedNames.has(name)); tries++) {
      const suffix = SUFFIXES[r.int(0, SUFFIXES.length - 1)];
      name = `${FIRST_NAMES[r.int(0, FIRST_NAMES.length - 1)]} ${LAST_NAMES[r.int(0, LAST_NAMES.length - 1)]}${suffix ? ' ' + suffix : ''}`;
    }
    usedNames.add(name);
    const trueOverall = clamp(Math.round(quantile(entry.pos, rookiePercentile(rank)) - T.rookieDiscount + gaussian(r) * 1.5), T.minOverall, 95);
    // Kickers are not taken early: their displayed grade is held down so they sort into the late rounds.
    const grade = entry.pos === 'K' ? clamp(trueOverall - 15, T.minOverall, 80) : clamp(Math.round(trueOverall + gaussian(r) * T.scoutingNoise), T.minOverall, 99);
    const [school, region] = SCHOOLS[r.int(0, SCHOOLS.length - 1)];
    const c = COMBINE[entry.pos];
    const athletic = (trueOverall - 70) / 100;
    const traits = TRAITS[entry.pos];
    const id = `dp-${draftYear}-${String(entry.i).padStart(3, '0')}`;
    if (existingIds.has(id)) return;
    out.push({
      id, name, position: entry.pos as DraftProspect['position'], school, region: REGION[region], projectedRound: 7, scoutingGrade: grade,
      overall: trueOverall, potential: potentialFor(entry.g), scoutingProgress: 0, age: r.chance(0.35) ? 21 : r.chance(0.65) ? 22 : r.chance(0.8) ? 23 : 24,
      combineStats: {
        fortyYard: Math.round((c.forty - athletic * 0.3 + gaussian(r) * 0.06) * 100) / 100, bench: Math.max(4, Math.round(c.bench + gaussian(r) * 4)),
        vertical: Math.round(c.vertical + gaussian(r) * 2.5 + athletic * 5), broadJump: Math.round(c.broad + gaussian(r) * 4 + athletic * 8)
      },
      traits: [traits[r.int(0, traits.length - 1)]], hiddenTraits: [HIDDEN_TRAITS[r.int(0, HIDDEN_TRAITS.length - 1)]],
      interviewStatus: 'NONE'
    });
  });
  // Projected round from the displayed grade (what every team sees), not from the hidden true overall.
  [...out].sort((a, b) => b.scoutingGrade - a.scoutingGrade).forEach((p, i) => { p.projectedRound = Math.min(T.draftRounds, Math.ceil((i + 1) / T.picksPerRound)); });
  return out;
}

const ARCHETYPE: Record<Pos, string> = { QB: 'Field General', RB: 'Power Back', WR: 'Possession', TE: 'Possession', OL: 'Pass Protector', DL: 'Power Rusher', LB: 'Run Stopper', CB: 'Zone Corner', S: 'Zone Safety', K: 'Accurate' };
const SCHEME: Record<Pos, string> = { QB: 'West Coast', RB: 'Zone', WR: 'West Coast', TE: 'Balanced', OL: 'Zone', DL: 'Base 4-3', LB: 'Base 4-3', CB: 'Cover 3', S: 'Cover 3', K: 'Balanced' };
const PERSONALITIES: PlayerPersonality[] = ['Leader', 'Workhorse', 'Normal', 'Normal', 'Ring Chaser'];

/** The true overall of a prospect. Prospects from before generated classes (no `overall`) get it from the displayed grade. */
export const trueOverall = (prospect: DraftProspect): number => prospect.overall ?? clamp(prospect.scoutingGrade - 5, T.minOverall, 95);

/** Builds the player a drafted or signed prospect becomes. The rookie keeps his id, so a pick can be traced. */
export function prospectToPlayer(prospect: DraftProspect, teamId: string, contract: Contract): Player {
  const pos = prospect.position as Pos;
  const overall = trueOverall(prospect);
  const trait: Player['developmentTrait'] = prospect.potential === 'S' ? (overall >= 80 ? 'X-Factor' : 'Superstar') : prospect.potential === 'A' ? 'Star' : 'Normal';
  const rng = createRng(`offseason/player/${prospect.id}`);
  return {
    id: `pl-${prospect.id}`, name: prospect.name, position: prospect.position, age: prospect.age ?? 22, overall, schemeOvr: overall, morale: 80, fatigue: 100,
    archetype: ARCHETYPE[pos], personality: PERSONALITIES[rng.int(0, PERSONALITIES.length - 1)], scheme: SCHEME[pos], developmentTrait: trait, potential: trait,
    stats: { gamesPlayed: 0 }, contract, teamId, durability: 85, trainingFocus: 'Balanced'
  } as Player;
}

/** A replacement level player to cover a hole when the pool has nobody: the 15th percentile of the position. */
export function replacementPlayer(id: string, pos: Pos, quantile: Quantile, contract: Contract, teamId: string, seed: string): Player {
  const rng = createRng(seed);
  const overall = clamp(Math.round(quantile(pos, 0.15) + gaussian(rng) * 1.5), T.minOverall, 90);
  const age = rng.int(24, 28);
  return {
    id, name: `${FIRST_NAMES[rng.int(0, FIRST_NAMES.length - 1)]} ${LAST_NAMES[rng.int(0, LAST_NAMES.length - 1)]}`, position: pos as Player['position'], age, overall, schemeOvr: overall,
    morale: 70, fatigue: 100, archetype: ARCHETYPE[pos], personality: 'Normal', scheme: SCHEME[pos], developmentTrait: 'Normal', potential: 'Normal',
    stats: { gamesPlayed: 0 }, contract, teamId, durability: 80, trainingFocus: 'Balanced'
  } as Player;
}
