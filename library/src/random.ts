import { generateMersenne53Randomizer } from "@faker-js/faker";
import type { Faker, Randomizer } from "@faker-js/faker";

/** Yields numbers in [0, 1), each call consuming one draw. */
export type Random = () => number;

/**
 * The MT19937 generator behind faker's default randomizer, drawing the same
 * 53-bit sequence for the same seed, on a typed array and seeded on first use:
 * faker seeds its own when it is built, then again when it is given a seed.
 */
export function createRandomizer(): Randomizer {
  const state = new Int32Array(624);
  let index = 624;
  let seed: number | undefined = Math.ceil(Math.random() * (2 ** 53 - 1));
  // Array seeds are rare: left to faker's own implementation.
  let fallback: Randomizer | null = null;

  const twist = () => {
    for (let i = 0; i < 624; i++) {
      const next = state[i === 623 ? 0 : i + 1]!;
      const y = (state[i]! & 0x80000000) | (next & 0x7fffffff);
      state[i] =
        state[i < 227 ? i + 397 : i - 227]! ^
        (y >>> 1) ^
        (-(y & 1) & 0x9908b0df);
    }
    index = 0;
  };
  const start = () => {
    let word = seed! | 0;
    state[0] = word;
    for (let i = 1; i < 624; i++) {
      word = (Math.imul(1812433253, word ^ (word >>> 30)) + i) | 0;
      state[i] = word;
    }
    seed = undefined;
    index = 624;
  };
  const draw = () => {
    if (index === 624) twist();
    let y = state[index++]!;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    return (y ^ (y >>> 18)) >>> 0;
  };

  return {
    next: () => {
      if (fallback) return fallback.next();
      if (seed !== undefined) start();
      const high = draw() >>> 5;
      return (high * 67108864 + (draw() >>> 6)) * 1.1102230246251565e-16;
    },
    seed: (value) => {
      if (typeof value === "number") {
        fallback = null;
        seed = value;
      } else {
        fallback = generateMersenne53Randomizer();
        fallback.seed(value);
      }
    },
  };
}

const randoms = new WeakMap<Faker, Random>();
let lastFaker: Faker | undefined;
let lastRandom: Random = () => 0;

/**
 * The source of entropy of `faker`, whichever randomizer it was built with:
 * drawing from it and drawing through faker's methods advance one sequence.
 */
export function randomOf(faker: Faker): Random {
  // A generator draws a whole value from one faker: the map is only read when
  // generators alternate.
  if (faker === lastFaker) return lastRandom;
  let random = randoms.get(faker);
  if (random === undefined) {
    // Where faker keeps its randomizer is not part of its types, and moved
    // between minor versions; `number.float()` is one draw, unchanged.
    const { fakerCore, _randomizer } = faker as unknown as {
      fakerCore?: { randomizer?: Randomizer };
      _randomizer?: Randomizer;
    };
    const randomizer = fakerCore?.randomizer ?? _randomizer;
    random = randomizer ? () => randomizer.next() : () => faker.number.float();
    randoms.set(faker, random);
  }
  lastFaker = faker;
  lastRandom = random;
  return random;
}

/** An integer of [min, max], in one draw. */
export function intBetween(random: Random, min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1));
}

/** One of `values`, which must not be empty. */
export function pickOne<T>(random: Random, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)]!;
}

export const ALPHANUMERICS =
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * `length` characters of `alphabet`. With the default one this is
 * `faker.string.alphanumeric(length)`, draw for draw: faker rebuilds and
 * filters its 62-character alphabet on every call.
 */
export function characters(
  random: Random,
  length: number,
  alphabet: string = ALPHANUMERICS,
): string {
  let text = "";
  for (let i = 0; i < length; i++) {
    text += alphabet[Math.floor(random() * alphabet.length)]!;
  }
  return text;
}

const HEX = "0123456789abcdef";

/**
 * `faker.string.uuid()` (version 4), draw for draw: faker draws the 30 free
 * digits first, the variant digit last.
 */
export function uuid(random: Random): string {
  const head = `${characters(random, 8, HEX)}-${characters(random, 4, HEX)}-4${characters(random, 3, HEX)}-`;
  const tail = `${characters(random, 3, HEX)}-${characters(random, 12, HEX)}`;
  return `${head}${HEX[Math.floor(random() * 4 + 8)]!}${tail}`;
}
