/** The randomizer equals faker's, draw for draw, and what it feeds is sound. */
import { test } from "node:test";
import {
  base,
  en,
  Faker,
  generateMersenne32Randomizer,
  generateMersenne53Randomizer,
} from "@faker-js/faker";
import * as v from "valibot";
import { assert, assertEquals } from "./+assert.ts";
import {
  characters,
  createRandomizer,
  intBetween,
  pickOne,
  randomOf,
  uuid,
} from "../src/random.ts";

const SEEDS: (number | number[])[] = [
  0,
  1,
  42,
  -1,
  -5.5,
  1.5,
  2 ** 31,
  2 ** 32 + 7,
  2 ** 53 - 1,
  1e300,
  Number.NaN,
  987654321,
  [1, 2, 3],
  [],
];

test("createRandomizer draws faker's sequence for every kind of seed", () => {
  for (const seed of SEEDS) {
    const expected = generateMersenne53Randomizer();
    const actual = createRandomizer();
    expected.seed(seed);
    actual.seed(seed);
    // Twice the state's size, so that it is renewed on the way.
    for (let i = 0; i < 1300; i++) {
      assert(expected.next() === actual.next(), `seed ${seed}, draw ${i}`);
    }
  }
});

test("a numeric seed after an array one is honoured", () => {
  const randomizer = createRandomizer();
  randomizer.seed([1, 2]);
  randomizer.next();
  randomizer.seed(42);
  const expected = generateMersenne53Randomizer();
  expected.seed(42);
  assertEquals(randomizer.next(), expected.next());
});

test("faker built on createRandomizer draws the values it always drew", () => {
  const expected = new Faker({ locale: [en, base] });
  const randomizer = createRandomizer();
  const actual = new Faker({ locale: [en, base], randomizer });
  for (const seed of SEEDS) {
    expected.seed(seed);
    actual.seed(seed);
    for (let i = 0; i < 20; i++) {
      assertEquals(actual.string.uuid(), expected.string.uuid());
      assertEquals(actual.internet.email(), expected.internet.email());
    }
  }
});

test("randomOf draws from the randomizer the faker was given", () => {
  // Reads `this`, as a class instance would.
  const randomizer = {
    value: 0.25,
    next() {
      return this.value;
    },
    seed() {},
  };
  const custom = new Faker({ locale: [en, base], randomizer });
  const other = new Faker({ locale: [en, base], seed: 1 });
  assertEquals(randomOf(custom)(), 0.25);
  assert(randomOf(other)() !== 0.25);
  assertEquals(randomOf(custom)(), 0.25);
});

test("intBetween and pickOne reach both ends and nothing else", () => {
  const faker = new Faker({ locale: [en, base], seed: 3 });
  const random = randomOf(faker);
  const ints = new Set<number>();
  const picked = new Set<string>();
  for (let i = 0; i < 200; i++) {
    ints.add(intBetween(random, -1, 2));
    picked.add(pickOne(random, ["a", "b", "c"]));
  }
  assertEquals([...ints].sort(), [-1, 0, 1, 2]);
  assertEquals([...picked].sort(), ["a", "b", "c"]);
});

/** One with the 32 bits of the coarser randomizers. */
function coarse(): () => number {
  const randomizer = generateMersenne32Randomizer();
  randomizer.seed(9);
  return () => randomizer.next();
}

test("characters are drawn evenly from the whole alphabet", () => {
  const random = coarse();
  for (const alphabet of ["01", "0123456789", "abcdefghijklmnopqrstuvwxyz"]) {
    const counts = new Map<string, number>();
    const total = 500 * alphabet.length;
    for (const character of characters(random, total, alphabet)) {
      counts.set(character, (counts.get(character) ?? 0) + 1);
    }
    assertEquals([...counts.keys()].sort().join(""), alphabet);
    for (const [character, count] of counts) {
      assert(count > 380 && count < 620, `${character}: ${count} times`);
    }
  }
  assertEquals(new Set(characters(random, 5000)).size, 62);
});

test("characters has the length asked for", () => {
  const random = coarse();
  for (let length = 0; length < 70; length++) {
    assertEquals(characters(random, length).length, length);
  }
  assertEquals(characters(random, 40, "x"), "x".repeat(40));
});

test("uuid is a version 4 UUID, whatever is drawn", () => {
  const schema = v.pipe(v.string(), v.uuid());
  const layout =
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
  assertEquals(
    uuid(() => 0),
    "00000000-0000-4000-8000-000000000000",
  );
  assertEquals(
    uuid(() => 1 - 2 ** -53),
    "ffffffff-ffff-4fff-bfff-ffffffffffff",
  );
  const random = coarse();
  const digits = Array.from({ length: 36 }, () => new Set<string>());
  for (let i = 0; i < 500; i++) {
    const text = uuid(random);
    assert(layout.test(text) && v.is(schema, text), text);
    [...text].forEach((digit, place) => {
      digits[place]!.add(digit);
    });
  }
  // The hyphens, the version, the variant, and 30 free digits.
  const sizes = digits.map(({ size }) => size).sort((a, b) => a - b);
  assertEquals(sizes, [1, 1, 1, 1, 1, 4, ...Array(30).fill(16)]);
});
