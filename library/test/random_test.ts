/** The replacement draws equal faker's, draw for draw. */
import { test } from "node:test";
import { base, en, Faker, generateMersenne53Randomizer } from "@faker-js/faker";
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
    const random = randomOf(actual);
    for (let i = 0; i < 20; i++) {
      assertEquals(uuid(random), expected.string.uuid());
      assertEquals(characters(random, i), expected.string.alphanumeric(i));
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
