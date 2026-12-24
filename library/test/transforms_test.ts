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
