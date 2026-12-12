/**
 * Seeded random numbers for the match sim. Pure and deterministic: the same seed always gives the same sequence,
 * in any browser or Node version. Nothing in engine/sim may call Math.random.
 *
 * Generator: SFC32 (small, fast, passes PractRand). Seeding: cyrb128 string hash, so any string or number seeds it.
 */

export interface Rng {
  /** The seed string this generator was built from. */
  readonly seed: string;
  /** Uniform in [0, 1). */
  next(): number;
  /** Integer in [min, max], both inclusive. */
  int(min: number, max: number): number;
  /** True with probability p (clamped to 0..1). */
  chance(p: number): boolean;
  /** Picks an item with probability proportional to its weight. Weights must be non negative with a positive sum. */
  weighted<T>(items: { item: T; weight: number }[]): T;
  /**
   * An independent generator derived from this one's seed and a label. It does not consume this generator's state,
   * so adding a draw in one subsystem never shifts the numbers another subsystem sees.
   */
  fork(label: string): Rng;
}

function cyrb128(text: string): [number, number, number, number] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

export function createRng(seed: string | number): Rng {
  const seedText = String(seed);
  let [a, b, c, d] = cyrb128(seedText);

  const next = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  // Warm up: the first few outputs of a freshly seeded generator are weakly mixed.
  for (let i = 0; i < 12; i++) next();

  const rng: Rng = {
    seed: seedText,
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    chance: p => next() < p,
    weighted: items => {
      const total = items.reduce((sum, entry) => sum + entry.weight, 0);
      if (!(total > 0)) throw new Error('weighted: weights must have a positive sum');
      let target = next() * total;
      for (const entry of items) {
        target -= entry.weight;
        if (target < 0) return entry.item;
      }
      return items[items.length - 1].item;
    },
    fork: label => createRng(`${seedText}/${label}`)
  };
  return rng;
}

// ---------------------------------------------------------------------------
// Small math helpers shared by the sim modules
// ---------------------------------------------------------------------------

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Log odds. Probabilities are clamped away from 0 and 1 so the result is always finite. */
export const logit = (p: number) => {
  const q = clamp(p, 1e-6, 1 - 1e-6);
  return Math.log(q / (1 - q));
};

export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Moves a probability by `shift` on the log odds scale. A shift of 0 returns the same probability. */
export const shiftProbability = (p: number, shift: number) => sigmoid(logit(p) + shift);
