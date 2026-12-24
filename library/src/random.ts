import type { Randomizer } from "@faker-js/faker";
import { Faker } from "./faker.ts";

/** Yields numbers in [0, 1), each call consuming one draw. */
export type Random = () => number;

/**
 * The MT19937 generator behind faker's default randomizer, drawing the same
 * 53-bit sequence for the same seed, on a typed array and seeded on first use:
 * faker seeds its own when it is built, then again when it is given a seed.
 */
export function createRandomizer(): Randomizer {
  const state = new Int32Array(624);
  let index = 0;
  let seed: number | undefined = Math.ceil(Math.random() * (2 ** 53 - 1));
  // Array seeds are rare: left to faker's own implementation.
  let fallback: Faker | null = null;

  const start = () => {
    let word = seed! | 0;
    state[0] = word;
    for (let i = 1; i < 624; i++) {
      word = (Math.imul(1812433253, word ^ (word >>> 30)) + i) | 0;
      state[i] = word;
    }
    seed = undefined;
    index = 0;
  };
  // Renews one word per draw rather than all of them every 624: most
  // generators draw a few dozen numbers.
  const draw = () => {
    const i = index;
    index = i === 623 ? 0 : i + 1;
    const mixed = (state[i]! & 0x80000000) | (state[index]! & 0x7fffffff);
    let y =
      state[i < 227 ? i + 397 : i - 227]! ^
      (mixed >>> 1) ^
      (-(mixed & 1) & 0x9908b0df);
    state[i] = y;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    return (y ^ (y >>> 18)) >>> 0;
  };

  return {
    next: () => {
      if (fallback) return fallback.number.float();
      if (seed !== undefined) start();
      const high = draw() >>> 5;
      return (high * 67108864 + (draw() >>> 6)) * 1.1102230246251565e-16;
    },
    seed: (value) => {
      if (typeof value === "number") {
        fallback = null;
        seed = value;
      } else {
        fallback = new Faker({ locale: {} });
        fallback.seed(value);
      }
    },
  };
}

/** A fixed sequence, so that a plan does not depend on when it is made. */
export function fixedRandom(): Random {
  let state = 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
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

/** `length` characters of `alphabet`, as many as it can from each draw. */
export function characters(
  random: Random,
  length: number,
  alphabet: string = ALPHANUMERICS,
): string {
  const size = alphabet.length;
  // Within the integers engines are quick at, and the 32 bits a randomizer of
  // the user's may be limited to.
  let each = 1;
  let span = size;
  for (; each < 30 && span * size <= 1 << 30; span *= size) each++;
  let text = "";
  for (let left = length; left > 0; left -= each) {
    let drawn = Math.floor(random() * span);
    for (let i = Math.min(left, each); i > 0; i--) {
      text += alphabet[drawn % size]!;
      drawn = (drawn / size) | 0;
    }
  }
  return text;
}

const pairs: string[] = [];

/** Two hexadecimal digits. */
const byte = (bits: number) => pairs[bits & 255]!;

/** A version 4 UUID. */
export function uuid(random: Random): string {
  for (let i = pairs.length; i < 256; i++) {
    pairs.push((i + 256).toString(16).slice(1));
  }
  const a = Math.floor(random() * 4294967296);
  const b = Math.floor(random() * 4294967296);
  const c = Math.floor(random() * 4294967296);
  const d = Math.floor(random() * 4294967296);
  return (
    `${byte(a >>> 24)}${byte(a >>> 16)}${byte(a >>> 8)}${byte(a)}-` +
    `${byte(b >>> 24)}${byte(b >>> 16)}-` +
    `${byte(((b >>> 8) & 0x0f) | 0x40)}${byte(b)}-` +
    `${byte(((c >>> 24) & 0x3f) | 0x80)}${byte(c >>> 16)}-` +
    `${byte(c >>> 8)}${byte(c)}${byte(d >>> 24)}${byte(d >>> 16)}${byte(d >>> 8)}${byte(d)}`
  );
}
