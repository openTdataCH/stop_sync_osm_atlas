/**
 * Tiny deterministic property-based testing helpers (zero external dependencies).
 *
 * Uses a seeded Mulberry32 PRNG so every failure is 100% reproducible across CI runs.
 */

export interface Rng {
  /** Uniform float in [0, 1). */
  next(): number;
}

export type Gen<T> = (rng: Rng) => T;

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

export function int(min: number, max: number): Gen<number> {
  return (rng) => min + Math.floor(rng.next() * (max - min + 1));
}

export function float(min: number, max: number, decimals = 6): Gen<number> {
  const factor = 10 ** decimals;
  return (rng) => Math.round((min + rng.next() * (max - min)) * factor) / factor;
}

export function bool(): Gen<boolean> {
  return (rng) => rng.next() < 0.5;
}

export function pick<T>(items: readonly T[]): Gen<T> {
  if (items.length === 0) {
    throw new Error('pick() requires a non-empty array');
  }
  return (rng) => items[Math.floor(rng.next() * items.length)]!;
}

export function str(alphabet: string, minLen: number, maxLen: number): Gen<string> {
  const lenGen = int(minLen, maxLen);
  return (rng) => {
    const len = lenGen(rng);
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += alphabet[Math.floor(rng.next() * alphabet.length)]!;
    }
    return out;
  };
}

export function array<T>(itemGen: Gen<T>, minLen: number, maxLen: number): Gen<T[]> {
  const lenGen = int(minLen, maxLen);
  return (rng) => {
    const len = lenGen(rng);
    const out: T[] = [];
    for (let i = 0; i < len; i += 1) {
      out.push(itemGen(rng));
    }
    return out;
  };
}

export function record<T extends Record<string, unknown>>(spec: {
  [K in keyof T]: Gen<T[K]>;
}): Gen<T> {
  const keys = Object.keys(spec) as Array<keyof T>;
  return (rng) => {
    const out = {} as T;
    for (const key of keys) {
      out[key] = spec[key](rng);
    }
    return out;
  };
}

export function subset<T>(items: readonly T[]): Gen<T[]> {
  return (rng) => items.filter(() => rng.next() < 0.5);
}

export function forAll<T>(
  seed: number,
  runs: number,
  gen: Gen<T>,
  prop: (value: T, iteration: number) => void,
): void {
  const rng = createRng(seed);
  for (let i = 0; i < runs; i += 1) {
    const sample = gen(rng);
    try {
      prop(sample, i);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      let serialized: string;
      try {
        serialized = JSON.stringify(sample);
      } catch {
        serialized = String(sample);
      }
      throw new Error(
        `Property failed on seed=${seed} iteration=${i}\nInput: ${serialized}\nCause: ${detail}`,
        { cause: error },
      );
    }
  }
}
