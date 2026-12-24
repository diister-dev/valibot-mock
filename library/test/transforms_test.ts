/**
 * Locks the input/output model: every node generates an INPUT of its schema,
 * hooks included, and the output is computed by one parse of the root. A
 * transformation is applied exactly once, however deep its schema is.
 */
import { test } from "node:test";
import * as v from "valibot";
import { createMockGenerator, fake, SKIP } from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./+assert.ts";

/** Fails on `x!!`, what applying the transformation twice gives. */
const marked = v.pipe(
  v.string(),
  v.regex(/^[a-z]{3}$/),
  v.transform((text) => `${text}!`),
);
const ONCE = /^[a-z]{3}!$/;

const NESTINGS: Record<
  string,
  [schema: v.GenericSchema, found: (output: any) => string[]]
> = {
  root: [marked, (x) => [x]],
  object: [v.object({ a: marked }), (x) => [x.a]],
  "object in object": [
    v.object({ o: v.object({ a: marked }) }),
    (x) => [x.o.a],
  ],
  "checked object": [
    v.pipe(
      v.object({ a: marked }),
      v.check(() => true),
    ),
    (x) => [x.a],
  ],
  array: [v.array(marked), (x) => x],
  tuple: [v.tuple([marked, marked]), (x) => x],
  record: [v.record(v.string(), marked), (x) => Object.values(x)],
  map: [v.map(marked, marked), (x) => [...x.keys(), ...x.values()]],
  set: [v.set(marked), (x) => [...x]],
  optional: [v.optional(marked), (x) => (x === undefined ? [] : [x])],
  nullable: [v.nullable(marked), (x) => (x === null ? [] : [x])],
  nonNullish: [v.nonNullish(v.nullish(marked)), (x) => [x]],
  union: [
    v.union([v.number(), marked]),
    (x) => (typeof x === "number" ? [] : [x]),
  ],
  variant: [
    v.variant("t", [
      v.object({ t: v.literal("a"), a: marked }),
      v.object({ t: v.literal("b") }),
    ]),
    (x) => (x.t === "a" ? [x.a] : []),
  ],
  intersect: [
    v.intersect([v.object({ a: marked }), v.object({ b: v.number() })]),
    (x) => [x.a],
  ],
  lazy: [v.lazy(() => marked), (x) => [x]],
  "nested pipe": [
    v.pipe(
      marked,
      v.check(() => true),
    ),
    (x) => [x],
  ],
};

for (const [name, [schema, found]] of Object.entries(NESTINGS)) {
  test(`a transformation is applied once: ${name}`, () => {
    const outputs = createMockGenerator(schema, {
      faker: { seed: 1 },
    })
      .generateMany(30)
      .flatMap(found);
    assert(outputs.length > 0, "the transformed value never showed up");
    for (const output of outputs) assert(ONCE.test(output), output);
  });
}

test("a transformation that changes the type works at any depth", () => {
  const schema = v.object({
    length: v.pipe(
      v.string(),
      v.transform((text) => text.length),
    ),
    dates: v.pipe(
      v.array(v.pipe(v.string(), v.isoTimestamp(), v.toDate())),
      v.minLength(1),
    ),
    tag: v.pipe(
      v.object({ name: v.string() }),
      v.transform(({ name }) => name),
    ),
  });
  for (const output of createMockGenerator(schema).generateMany(30)) {
    assertEquals(typeof output.length, "number");
    assert(output.dates.every((date) => date instanceof Date));
    assertEquals(typeof output.tag, "string");
  }
});

test("a transformation runs once per value generated", () => {
  let runs = 0;
  const schema = v.object({
    a: v.object({
      b: v.pipe(
        v.string(),
        v.transform((text) => {
          runs++;
          return text;
        }),
      ),
    }),
  });
  createMockGenerator(schema).generateMany(10);
  assertEquals(runs, 10);
});

test("checks after a transformation of an object see its result", () => {
  const schema = v.array(
    v.pipe(
      v.object({ a: v.number() }),
      v.transform(({ a }) => a * 2),
      v.number(),
      v.minValue(0),
    ),
  );
  for (const output of createMockGenerator(schema).generateMany(30)) {
    assert(output.every((value) => value >= 0));
  }
});

test("a transformation that throws on some values is given others", () => {
  const schema = v.pipe(
    v.array(
      v.pipe(
        v.object({ a: v.number() }),
        v.transform(({ a }) => {
          if (a < 0) throw new Error("negative");
          return a;
        }),
      ),
    ),
    v.length(20),
  );
  const [output] = createMockGenerator(schema).generateMany(1);
  assertEquals(output!.length, 20);
});

test("fake() returns an input: the pipe transforms it, once", () => {
  const schema = v.object({
    count: v.pipe(
      v.string(),
      fake(() => "7"),
      v.toNumber(),
    ),
    name: v.pipe(
      v.string(),
      v.transform((text) => `${text}!`),
      fake(() => "x"),
    ),
  });
  assertEquals(createMockGenerator(schema).generate(), {
    count: 7,
    name: "x!",
  });
});

test("fake() on a schema that receives a transformed value is not an input", () => {
  // 7 is what the inner number would be drawn as, not what the string is.
  const schema = v.pipe(
    v.string(),
    v.decimal(),
    v.transform(Number),
    v.pipe(
      v.number(),
      fake(() => 7),
    ),
  );
  assertEquals(typeof createMockGenerator(schema).generate(), "number");
});

test("resolve() returns an input: the pipe transforms it, once", () => {
  const schema = v.object({
    length: v.pipe(
      v.string(),
      v.transform((text) => text.length),
    ),
    name: v.pipe(
      v.string(),
      v.transform((text) => `${text}!`),
    ),
  });
  const output = createMockGenerator(schema, {
    resolve: ({ path }) => (path === "" ? SKIP : "abc"),
  }).generate();
  assertEquals(output, { length: 3, name: "abc!" });
});

test("a value supplied by a hook is stripped and copied like any other", () => {
  const shared = { x: 1, extra: 2 };
  const output = createMockGenerator(
    v.object({ a: v.object({ x: v.number() }) }),
    { resolve: ({ path }) => (path === "a" ? shared : SKIP) },
  ).generate();
  assertEquals(output, { a: { x: 1 } });
});

test("defaults fill in for the empty cases", () => {
  const schema = v.object({
    optional: v.optional(v.number(), 7),
    nullable: v.nullable(v.number(), 7),
    nullish: v.nullish(v.number(), 7),
    undefinedable: v.undefinedable(v.number(), 7),
    exact: v.exactOptional(v.number(), 7),
    computed: v.optional(v.array(v.number()), () => []),
    transformed: v.optional(
      v.pipe(v.string(), v.decimal(), v.toNumber()),
      "12",
    ),
  });
  const outputs = createMockGenerator(schema, {
    faker: { seed: 1 },
  }).generateMany(60);
  for (const key of [
    "optional",
    "nullable",
    "nullish",
    "undefinedable",
    "exact",
  ] as const) {
    assert(outputs.every((output) => typeof output[key] === "number"));
    assert(outputs.some((output) => output[key] === 7));
    assert(outputs.some((output) => output[key] !== 7));
  }
  assert(outputs.every((output) => Array.isArray(output.computed)));
  assert(outputs.every((output) => typeof output.transformed === "number"));
});

test("a default its own schema refuses is never relied on", () => {
  const schema = v.object({ a: v.optional(v.string(), 5 as never) });
  for (const output of createMockGenerator(schema).generateMany(20)) {
    assertEquals(typeof output.a, "string");
  }
});

test("a schema with a fallback is given values it does not fall back on", () => {
  const schema = v.object({
    a: v.fallback(
      v.pipe(
        v.number(),
        v.check((value) => value > 0),
      ),
      -1,
    ),
  });
  for (const output of createMockGenerator(schema).generateMany(30)) {
    assert(output.a > 0, `fell back: ${output.a}`);
  }
  assertThrows(
    () =>
      createMockGenerator(schema, {
        resolve: ({ path }) => (path === "a" ? "not a number" : SKIP),
      }).generate(),
    Error,
    '"a"',
  );
});

test("a union yields what parsing the value yields", () => {
  // The first option accepts the values of the second, and strips `b`.
  const schema = v.union([
    v.object({ a: v.string() }),
    v.object({ a: v.string(), b: v.number() }),
  ]);
  for (const output of createMockGenerator(schema).generateMany(20)) {
    assertEquals(Object.keys(output), ["a"]);
  }
  // Arrays and dates are objects too.
  const loose = v.union([v.looseObject({}), v.date(), v.array(v.string())]);
  for (const output of createMockGenerator(loose).generateMany(20)) {
    assertEquals(Object.getPrototypeOf(output), Object.prototype);
  }
});

test("a head that accepts anything takes the type of a later schema", () => {
  const schema = v.object({
    number: v.pipe(v.unknown(), v.number(), v.minValue(3)),
    object: v.pipe(v.any(), v.object({ a: v.number() })),
    list: v.pipe(v.unknown(), v.array(v.string()), v.minLength(2)),
  });
  for (const output of createMockGenerator(schema).generateMany(20)) {
    assert(output.number >= 3);
    assertEquals(typeof output.object.a, "number");
    assert(output.list.length >= 2);
  }
});

const a = v.object({ a: v.string() });
const ab = v.object({ a: v.string(), b: v.string() });
const letter = v.pipe(v.string(), v.email());

const holdsB = (value: unknown) => JSON.stringify(value).includes('"b":');

/**
 * Schemas whose parse changes an input that every node vouched for, and how a
 * value that was not parsed gives itself away.
 */
const CHANGING: Record<
  string,
  [schema: v.GenericSchema, unparsed: (value: any) => boolean]
> = {
  "an object schema further down a pipe": [
    v.object({ x: v.pipe(ab, a as v.GenericSchema<any>) }),
    holdsB,
  ],
  "the same behind a record": [
    v.object({
      x: v.pipe(v.record(v.string(), v.number()), v.object({}) as any),
    }),
    ({ x }) => Object.keys(x).length > 0,
  ],
  "a tuple that the array before it accepts": [
    v.union([v.array(a), v.tuple([ab])]),
    holdsB,
  ],
  "an array behind a nullable choice": [
    v.union([v.array(a), v.nullable(v.union([v.array(ab), v.number()]))]),
    holdsB,
  ],
  "an array of piped unknowns": [
    v.union([v.array(v.pipe(v.unknown(), a)), v.array(ab)]),
    holdsB,
  ],
  "a choice within a choice, with a fallback": [
    v.union([
      v.fallback(v.union([letter, v.null()]), "fallback"),
      v.array(v.number()),
    ]),
    Array.isArray,
  ],
  "a fallback further down a pipe": [
    v.union([
      v.pipe(v.unknown(), v.fallback(letter, "fallback")),
      v.array(v.number()),
    ]),
    Array.isArray,
  ],
};

for (const [name, [schema, unparsed]] of Object.entries(CHANGING)) {
  test(`the output is that of a parse: ${name}`, () => {
    for (let seed = 0; seed < 60; seed++) {
      const generator = createMockGenerator(schema, { faker: { seed } });
      assert(!unparsed(generator.generate()));
    }
  });
}

test("a type nobody knows is parsed: it may transform its input", () => {
  const upper: v.GenericSchema<string> = {
    ...v.string(),
    type: "upper",
    "~run": (dataset: any) => ({
      ...dataset,
      typed: true,
      value: String(dataset.value).toUpperCase(),
    }),
  } as never;
  const faked = v.object({
    a: v.pipe(
      upper,
      fake(() => "abc"),
    ),
  });
  assertEquals(createMockGenerator(faked).generate(), { a: "ABC" });
  const resolved = createMockGenerator(v.object({ a: upper }), {
    resolve: ({ path }) => (path === "a" ? "abc" : SKIP),
  });
  assertEquals(resolved.generate(), { a: "ABC" });
});

test("a variant whose discriminator has a fallback takes any option", () => {
  const schema = v.variant("t", [
    v.object({
      t: v.fallback(v.literal("a"), "a"),
      x: v.pipe(v.string(), v.minLength(30)),
    }),
    v.object({ t: v.literal("b"), x: v.pipe(v.string(), v.maxLength(5)) }),
  ]);
  const list = v.object({ list: v.pipe(v.array(schema), v.length(12)) });
  for (let seed = 0; seed < 50; seed++) {
    const generator = createMockGenerator(list, { faker: { seed } });
    assert(v.is(list, generator.generate()));
  }
});

test("a transformation that throws is given others below a check", () => {
  const picky = v.pipe(
    v.string(),
    v.minLength(1),
    v.transform((text) => {
      if (text.charCodeAt(0) % 2 === 1) throw new Error("odd");
      return text;
    }),
  );
  const items = v.pipe(v.array(picky), v.length(10));
  const schemas = [
    v.pipe(
      items,
      v.check(() => true),
    ),
    v.pipe(
      v.union([items]),
      v.check(() => true),
    ),
    v.intersect([v.object({ items }), v.object({ other: v.string() })]),
  ];
  for (const schema of schemas) {
    for (let seed = 0; seed < 40; seed++) {
      createMockGenerator(schema, { faker: { seed } }).generate();
    }
  }
});

test("a transformation that moves its date moves it once", () => {
  const nextYear = v.pipe(
    v.date(),
    v.transform((date) => {
      date.setUTCFullYear(date.getUTCFullYear() + 1);
      return date;
    }),
  );
  const year = (schema: v.GenericSchema<any, { d: Date }>) =>
    createMockGenerator(schema, { faker: { seed: 1 } })
      .generate()
      .d.getUTCFullYear();
  const yes = <T>() => v.check<T>(() => true);
  const once = year(v.object({ d: nextYear }));
  assertEquals(year(v.object({ d: v.pipe(nextYear, yes()) })), once);
  assertEquals(year(v.pipe(v.object({ d: nextYear }), yes())), once);
  const nested = v.object({
    deep: v.pipe(v.object({ set: v.set(nextYear) }), yes()),
  });
  for (const { deep } of createMockGenerator(nested, {
    faker: { seed: 1 },
  }).generateMany(20)) {
    // The usual dates are those of the year before the reference.
    for (const date of deep.set) assert(date.getUTCFullYear() <= 2026);
  }
});

test("a value of a hook is parsed as it is: subclasses, cycles", () => {
  class Day extends Date {}
  const day = new Day(5);
  const own = v.object({
    day: v.pipe(
      v.instance(Day),
      fake(() => day),
      v.transform((value) => [value]),
    ),
  });
  assert(createMockGenerator(own).generate().day[0] === day);

  const cyclic = v.object({
    any: v.pipe(
      v.any(),
      fake(() => {
        const value: { self?: unknown; list?: unknown[] } = {};
        value.self = value;
        value.list = [value];
        return value;
      }),
      v.check((value) => value.self === value && value.list[0] === value),
      v.transform((value) => Object.keys(value)),
    ),
  });
  assertEquals(createMockGenerator(cyclic).generate(), {
    any: ["self", "list"],
  });
});
