import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "./+assert.ts";
import * as v from "valibot";
import { createMockGenerator, MockGenerationError } from "../mod.ts";

test("generate(overrides) replaces top-level object fields", () => {
  const schema = v.object({
    id: v.string(),
    name: v.string(),
    age: v.number(),
  });
  const out = createMockGenerator(schema).generate({
    id: "fixed-id",
    name: "Alice",
  });
  assertEquals(out.id, "fixed-id");
  assertEquals(out.name, "Alice");
  assert(
    typeof out.age === "number",
    "non-overridden fields are still generated",
  );
});

test("generate() without overrides is unchanged", () => {
  const out = createMockGenerator(v.object({ a: v.string() })).generate();
  assert(typeof out.a === "string");
});

test("generateMany(count, fn) applies per-index overrides", () => {
  const schema = v.object({ ref: v.string(), n: v.number() });
  const rows = createMockGenerator(schema).generateMany(3, (i) => ({
    ref: `ref-${i}`,
  }));
  assertEquals(
    rows.map((r) => r.ref),
    ["ref-0", "ref-1", "ref-2"],
  );
});

test("generateMany(count, obj) applies the same overrides to every row", () => {
  const rows = createMockGenerator(v.object({ tag: v.string() })).generateMany(
    4,
    { tag: "same" },
  );
  assertEquals(
    rows.map((r) => r.tag),
    ["same", "same", "same", "same"],
  );
});

test("overrides replace fields of the output, and are not validated", () => {
  const schema = v.object({
    length: v.pipe(
      v.string(),
      v.transform((text) => text.length),
    ),
    n: v.pipe(v.number(), v.integer()),
  });
  assertEquals(createMockGenerator(schema).generate({ length: 3, n: 1.5 }), {
    length: 3,
    n: 1.5,
  });
});

test("a root that may be empty is drawn as an object to override", () => {
  const object = v.object({ a: v.string(), b: v.number() });
  for (const schema of [
    v.nullable(object),
    v.optional(object),
    v.nullish(object),
    v.union([v.null(), object]),
    v.lazy(() => v.nullable(object)),
  ]) {
    const rows = createMockGenerator(schema).generateMany(20, { a: "fixed" });
    for (const row of rows) {
      assertEquals(row?.a, "fixed");
      assertEquals(typeof row?.b, "number");
    }
  }
});

test("overrides without a plain object to apply to throw", () => {
  class Point {
    x: number;
    constructor(x: number) {
      this.x = x;
    }
  }
  const cases: [schema: v.GenericSchema, overrides: unknown][] = [
    [v.string(), "fixed"],
    [v.array(v.string()), ["fixed"]],
    [v.tuple([v.string()]), { 0: "fixed" }],
    [v.map(v.string(), v.string()), { size: 1 }],
    [v.date(), { a: 1 }],
    [v.object({ a: v.string() }), ["fixed"]],
    [
      v.pipe(
        v.object({ x: v.number() }),
        v.transform(({ x }) => new Point(x)),
      ),
      { x: 7 },
    ],
  ];
  for (const [schema, overrides] of cases) {
    const generator = createMockGenerator(schema);
    assertThrows(
      () => generator.generate(overrides as never),
      MockGenerationError,
      "overrides",
    );
  }
});

test("empty overrides change nothing, whatever the root", () => {
  const generator = createMockGenerator(v.date());
  assert(generator.generate({}) instanceof Date);
  // The index `map` passes is no override.
  const rows = [0, 1].map(
    createMockGenerator(v.object({ a: v.string() })).generate as () => unknown,
  );
  assertEquals(rows.length, 2);
});

test("an override named __proto__ does not change the prototype", () => {
  const row = createMockGenerator(v.object({ a: v.string() })).generate(
    JSON.parse('{"__proto__": {"polluted": true}}'),
  );
  assertEquals(Object.getPrototypeOf(row), Object.prototype);
  assertEquals(({} as { polluted?: boolean }).polluted, undefined);
});
