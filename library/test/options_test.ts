/** Locks the options of `createMockGenerator`: validation, caps, dates, locales. */
import { test } from "node:test";
import * as v from "valibot";
import {
  createMockGenerator,
  locales,
  type MockGeneratorOptions,
} from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./+assert.ts";

const INVALID: [name: string, options: MockGeneratorOptions][] = [
  ["maxAttempts", { maxAttempts: Number.NaN }],
  ["maxAttempts", { maxAttempts: Number.POSITIVE_INFINITY }],
  ["maxRegexAttempts", { maxRegexAttempts: Number.NaN }],
  ["defaultArrayMaxLength", { defaultArrayMaxLength: -1 }],
  [
    "defaultArrayMaxLength",
    { defaultArrayMaxLength: Number.POSITIVE_INFINITY },
  ],
  ["defaultStringMaxLength", { defaultStringMaxLength: Number.NaN }],
  ["defaultStringMaxLength", { defaultStringMaxLength: "9" as never }],
  ["optionalProbability", { optionalProbability: 1.5 }],
  ["optionalProbability", { optionalProbability: -0.1 }],
  ["optionalProbability", { optionalProbability: Number.NaN }],
  ["faker.seed", { faker: { seed: Number.NaN } }],
  ["faker.refDate", { faker: { refDate: "not a date" } }],
];

for (const [name, options] of INVALID) {
  test(`an unusable option throws when the generator is made: ${JSON.stringify(options)}`, () => {
    assertThrows(
      () => createMockGenerator(v.string(), options),
      RangeError,
      `"${name}"`,
    );
  });
}

test("a locale is a definition, not its name", () => {
  for (const locale of ["fr", ["fr"], [locales.fr, null]] as never[]) {
    assertThrows(
      () => createMockGenerator(v.string(), { faker: { locale } }),
      TypeError,
      'Invalid option "faker.locale": expected a locale definition, e.g. locales.fr',
    );
  }
});

test("fewer than one attempt means one", () => {
  for (const attempts of [0, -5, 0.5]) {
    const generator = createMockGenerator(v.object({ a: v.string() }), {
      maxAttempts: attempts,
      maxRegexAttempts: attempts,
    });
    assertEquals(typeof generator.generate().a, "string");
  }
});

test("the default caps give way to a larger minimum of the schema", () => {
  const generator = createMockGenerator(
    v.object({
      text: v.pipe(v.string(), v.minLength(30)),
      list: v.pipe(v.array(v.number()), v.minLength(15)),
      free: v.array(v.object({})),
      set: v.set(v.number()),
    }),
    { defaultStringMaxLength: 0, defaultArrayMaxLength: 0 },
  );
  const value = generator.generate();
  assert(value.text.length >= 30);
  assert(value.list.length >= 15);
  assertEquals(value.free, []);
  assertEquals(value.set.size, 0);
});

test("optionalProbability decides of what may be left out", () => {
  const text = v.string();
  interface Tree {
    text?: string | undefined;
    next?: Tree | undefined;
  }
  const tree: v.GenericSchema<Tree> = v.object({
    text: v.optional(text),
    next: v.optional(v.lazy(() => tree)),
  });
  const schema = v.object({
    a: v.optional(text),
    b: v.exactOptional(text),
    c: v.undefinedable(text),
    d: v.nullish(text),
    e: v.object({ f: v.optional(text), g: v.optional(v.never()) }),
    tree,
  });
  const present = (optionalProbability: number) =>
    createMockGenerator(schema, {
      optionalProbability,
      faker: { seed: 1 },
    })
      .generateMany(300)
      .map(({ a, b, c, d, e }) => [a, b, c, d, e.f])
      .map((all) => all.filter((one) => typeof one === "string").length);
  assertEquals(new Set(present(1)), new Set([5]));
  assertEquals(new Set(present(0)), new Set([0]));
  const mean = present(0.8).reduce((a, b) => a + b, 0) / 300 / 5;
  assert(Math.abs(mean - 0.8) < 0.05, `${mean}`);
});

test("a check wins over optionalProbability", () => {
  const some = v.object({
    a: v.optional(v.string()),
    b: v.optional(v.string()),
    c: v.optional(v.string()),
  });
  const count = (input: object) => Object.keys(input).length;
  for (const optionalProbability of [0, 1]) {
    for (const wanted of [0, 1, 3]) {
      const schema = v.pipe(
        some,
        v.check((input) => count(input) === wanted),
      );
      const options = { optionalProbability, faker: { seed: 1 } };
      const generator = createMockGenerator(schema, options);
      for (const value of generator.generateMany(20)) {
        assertEquals(count(value), wanted);
      }
    }
  }
});

test("generateMany() refuses a count that is not one", () => {
  const generator = createMockGenerator(v.string());
  assertEquals(generator.generateMany(0), []);
  for (const count of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assertThrows(() => generator.generateMany(count), RangeError, `${count}`);
  }
});

test("defaultArrayMaxLength applies to other collections once given", () => {
  const schema = v.object({
    set: v.set(v.number()),
    map: v.map(v.string(), v.number()),
    record: v.record(v.string(), v.number()),
  });
  const largest = (options: MockGeneratorOptions) => {
    const values = createMockGenerator(schema, {
      ...options,
      faker: { seed: 1 },
    }).generateMany(200);
    return [
      Math.max(...values.map(({ set }) => set.size)),
      Math.max(...values.map(({ map }) => map.size)),
      Math.max(...values.map(({ record }) => Object.keys(record).length)),
    ];
  };
  assertEquals(largest({}), [5, 5, 5]);
  assertEquals(largest({ defaultArrayMaxLength: 2 }), [2, 2, 2]);
  assertEquals(largest({ defaultArrayMaxLength: 12 }), [12, 12, 12]);
});

test("generators with other options share a schema without sharing its plans", () => {
  const schema = v.array(v.object({ text: v.string() }));
  const small = createMockGenerator(schema, {
    defaultArrayMaxLength: 2,
    defaultStringMaxLength: 2,
  });
  const large = createMockGenerator(schema, {
    defaultArrayMaxLength: 60,
    defaultStringMaxLength: 60,
    faker: { seed: 1 },
  });
  const lengths = { list: 0, text: 0 };
  for (let i = 0; i < 30; i++) {
    for (const { text } of large.generate()) {
      lengths.text = Math.max(lengths.text, text.length);
    }
    lengths.list = Math.max(lengths.list, large.generate().length);
    const list = small.generate();
    assert(list.length <= 2 && list.every(({ text }) => text.length <= 2));
  }
  assert(lengths.list > 20 && lengths.text > 20, JSON.stringify(lengths));
});

const dated = v.object({
  date: v.date(),
  file: v.file(),
  text: v.pipe(v.string(), v.isoTimestamp()),
});

function times(faker: NonNullable<MockGeneratorOptions["faker"]>): number[] {
  const value = createMockGenerator(dated, { faker }).generate();
  return [
    value.date.getTime(),
    value.file.lastModified,
    Date.parse(value.text),
  ];
}

const YEARS = 2 * 366 * 86_400_000;

test("refDate is what dates are drawn around, files included", () => {
  const year = Date.UTC(1990, 0, 1);
  for (const refDate of [year, new Date(year), "1990-01-01T00:00:00.000Z"]) {
    for (const time of times({ refDate })) {
      assert(Math.abs(time - year) < YEARS, new Date(time).toISOString());
    }
    assertEquals(times({ refDate, seed: 1 }), times({ refDate, seed: 1 }));
  }
});

test("a seed fixes the reference date, no seed follows the clock", () => {
  const RealDate = globalThis.Date;
  const later = Date.UTC(2055, 5, 1);
  const now = times({ seed: 1 });
  globalThis.Date = class extends RealDate {
    constructor(...args: any[]) {
      super(...((args.length === 0 ? [later] : args) as [number]));
    }
    static override now() {
      return later;
    }
  } as DateConstructor;
  try {
    assertEquals(times({ seed: 1 }), now);
    assert(times({})[0]! > later - YEARS);
  } finally {
    globalThis.Date = RealDate;
  }
  assert(Math.abs(now[0]! - Date.UTC(2025, 0, 1)) < YEARS);
});

test("English fills in for what a locale lacks", () => {
  const schema = v.object({
    firstname: v.string(),
    city: v.string(),
    phone: v.string(),
    company: v.string(),
    jobTitle: v.string(),
    address: v.string(),
    zipCode: v.string(),
    country: v.string(),
    description: v.string(),
    file: v.file(),
  });
  for (const [name, locale] of Object.entries(locales)) {
    for (const chain of [locale, [locale], [locale, locales.fr]]) {
      const generator = createMockGenerator(schema, {
        faker: { locale: chain, seed: 1 },
      });
      for (const value of generator.generateMany(5)) {
        assert(v.is(schema, value), name);
      }
    }
  }
});

test("a randomizer of the caller is the only source of entropy", () => {
  let draws = 0;
  const randomizer = {
    next: () => {
      draws++;
      return 0.25;
    },
    seed: () => {},
  };
  const schema = v.object({
    text: v.string(),
    id: v.pipe(v.string(), v.uuid()),
    list: v.array(v.number()),
    maybe: v.optional(v.boolean()),
    choice: v.union([v.number(), v.string()]),
  });
  const generate = () =>
    createMockGenerator(schema, { faker: { randomizer } }).generate();
  const first = generate();
  assert(draws > 0);
  assertEquals(generate(), first);
});

test("semantics: keys of the caller are normalized, undefined removes one", () => {
  const value = createMockGenerator(
    v.object({ first_name: v.string(), email: v.string(), SKU: v.string() }),
    {
      faker: { seed: 1 },
      semantics: {
        "First-Name": () => "Ada",
        sku: () => "X1",
        email: undefined,
      },
    },
  ).generate();
  assertEquals(value.first_name, "Ada");
  assertEquals(value.SKU, "X1");
  assert(!value.email.includes("@"));
});

test("semantics: a name found on Object.prototype means nothing", () => {
  const schema = v.object({ constructor: v.string(), valueOf: v.string() });
  const value = createMockGenerator(schema).generate();
  assert(/^[a-z ]+$/.test(value.constructor), value.constructor);
});
