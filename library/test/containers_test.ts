/** Locks what containers, wrappers and choices generate. */
import { test } from "node:test";
import * as v from "valibot";
import {
  createMockGenerator,
  fake,
  MockGenerationError,
  SKIP,
} from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./+assert.ts";

function draw<T extends v.GenericSchema>(
  schema: T,
  count = 60,
): v.InferOutput<T>[] {
  const values = createMockGenerator(schema, {
    faker: { seed: 1 },
  }).generateMany(count);
  // Meaningful for schemas without transformations: all those of this file.
  for (const value of values) v.assert(schema, value);
  return values;
}

test("an absent optional entry is left out of its object", () => {
  const values = draw(
    v.object({
      optional: v.optional(v.number()),
      nullish: v.nullish(v.number()),
      exact: v.exactOptional(v.number()),
    }),
  );
  for (const key of ["optional", "nullish", "exact"] as const) {
    assert(values.some((value) => !(key in value)));
    assert(values.some((value) => typeof value[key] === "number"));
    assert(
      values.every((value) => !(key in value) || value[key] !== undefined),
    );
  }
});

test("undefinedable sets its key, and other places hold undefined", () => {
  const values = draw(v.object({ a: v.undefinedable(v.number()) }));
  assert(values.every((value) => "a" in value));
  assert(values.some((value) => value.a === undefined));

  const tuples = draw(v.tuple([v.optional(v.number())]));
  assert(tuples.every((tuple) => tuple.length === 1));
  assert(tuples.some(([item]) => item === undefined));

  assert(draw(v.exactOptional(v.number())).every((x) => typeof x === "number"));
});

test("entries named like members of Object.prototype", () => {
  const values = draw(
    v.object({
      constructor: v.optional(v.string()),
      toString: v.exactOptional(v.string()),
      valueOf: v.string(),
    }),
  );
  assert(values.some((value) => Object.hasOwn(value, "constructor")));
  assert(values.every((value) => typeof value.valueOf === "string"));
});

test("records never hold a key that valibot drops", () => {
  const keys = v.picklist(["__proto__", "constructor", "prototype", "a"]);
  for (const value of draw(v.record(keys, v.object({ x: v.number() })))) {
    assertEquals(Object.keys(value), ["a"]);
    assertEquals(Object.getPrototypeOf(value), Object.prototype);
  }
});

test("objects and tuples with a rest get some, of its type", () => {
  const objects = draw(v.objectWithRest({ a: v.string() }, v.number()));
  assert(objects.some((value) => Object.keys(value).length > 1));
  const tuples = draw(v.tupleWithRest([v.string()], v.number()));
  assert(tuples.some((value) => value.length > 1));
  const sized = draw(
    v.pipe(v.tupleWithRest([v.string()], v.number()), v.minLength(6)),
  );
  assert(sized.every((value) => value.length >= 6));
});

test("sizes are honoured, beyond the defaults too", () => {
  const { minLength, maxLength, length } = v;
  const array = v.array(v.boolean());
  draw(v.pipe(array, length(15)));
  draw(v.pipe(array, minLength(1), minLength(20)));
  draw(v.pipe(array, maxLength(100), maxLength(1)));
  draw(v.pipe(array, v.notLength(2)));
  draw(v.pipe(v.set(v.number()), v.minSize(8)));
  draw(v.pipe(v.set(v.number()), v.size(2)));
  draw(v.pipe(v.map(v.string(), v.number()), v.size(10)));
  draw(v.pipe(v.record(v.string(), v.number()), v.minEntries(8)));
  draw(v.pipe(v.record(v.string(), v.number()), v.maxEntries(0)));
});

test("collections of few possible members reach their size", () => {
  const letters = v.picklist([..."abcdefghijklmnopqrstuvwxyz"]);
  for (const set of draw(v.pipe(v.set(letters), v.size(26)))) {
    assertEquals(set.size, 26);
  }
  draw(v.pipe(v.set(v.boolean()), v.size(2)));
  draw(v.pipe(v.map(v.enum({ A: "a", B: "b" }), v.number()), v.size(2)));
  draw(v.pipe(v.record(v.picklist(["a", "b"]), v.boolean()), v.entries(2)));
  // With a hook, every member is still offered to it.
  let offered = 0;
  const { size } = createMockGenerator(
    v.pipe(v.set(v.picklist(["a", "b", "c"])), v.size(3)),
    {
      resolve: ({ path }) => {
        if (path !== "") offered++;
        return SKIP;
      },
    },
  ).generate();
  assertEquals(size, 3);
  assert(offered >= 3);

  assertThrows(
    () => createMockGenerator(v.pipe(v.set(v.boolean()), v.size(3))).generate(),
    MockGenerationError,
    "distinct",
  );
});

test("checks on the items of an array are met item by item", () => {
  const digit = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10));
  draw(
    v.pipe(
      v.array(digit),
      v.length(10),
      v.checkItems((item, index, items) => items.indexOf(item) === index),
    ),
    20,
  );
  draw(
    v.pipe(
      v.array(v.number()),
      v.everyItem((item) => item > 0),
      v.length(10),
    ),
  );
  draw(v.pipe(v.array(v.number()), v.includes(5), v.length(3)));
  draw(v.pipe(v.array(digit), v.excludes(5), v.length(10)));
  draw(
    v.pipe(
      v.array(v.number()),
      v.someItem((item) => item > 900),
    ),
  );
});

test("an impossible branch gives way to another", () => {
  const values = draw(
    v.object({
      optional: v.optional(v.never()),
      nullable: v.nullable(v.never()),
      array: v.array(v.never()),
      record: v.record(v.string(), v.never()),
      map: v.map(v.string(), v.never()),
      set: v.set(v.never()),
      union: v.union([v.never(), v.string()]),
      nested: v.optional(v.object({ a: v.object({ b: v.never() }) })),
    }),
  );
  for (const value of values) {
    assertEquals(value.array, []);
    assertEquals(typeof value.union, "string");
    assert(!("optional" in value) && !("nested" in value));
  }
});

test("non_* wrappers avoid every empty value behind them", () => {
  const empties = v.nullish(v.union([v.null(), v.undefined(), v.number()]));
  assert(draw(v.nonNullish(empties)).every((x) => typeof x === "number"));
  assert(draw(v.nonNullable(empties)).every((x) => x !== null));
  assert(draw(v.nonOptional(empties)).some((x) => x === null));
  draw(v.required(v.partial(v.object({ a: v.string(), b: v.number() }))));
  // The default is what the wrapper refuses.
  draw(v.nonNullable(v.optional(v.nullable(v.number()), null)));
});

test("every option of a variant is drawn, nested ones included", () => {
  const schema = v.variant("type", [
    v.variant("kind", [
      v.object({ type: v.literal("a"), kind: v.literal("x") }),
      v.object({ type: v.literal("a"), kind: v.literal("y") }),
    ]),
    v.object({ type: v.picklist(["b", "c"]) }),
  ]);
  const seen = new Set(
    draw(schema).map((value) =>
      "kind" in value ? `${value.type}${value.kind}` : value.type,
    ),
  );
  assertEquals([...seen].sort(), ["ax", "ay", "b", "c"]);
});

test("variant options that a discriminator does not tell apart", () => {
  draw(
    v.variant("type", [
      v.object({
        type: v.picklist(["a", "b"]),
        value: v.pipe(v.number(), v.minValue(100)),
      }),
      v.object({
        type: v.literal("b"),
        value: v.pipe(v.number(), v.maxValue(3)),
      }),
    ]),
  );
});

test("an intersection satisfies all its sides at once", () => {
  const bounded = v.pipe(v.number(), v.minValue(0), v.maxValue(5));
  const [value] = draw(
    v.intersect([
      v.object({
        kind: v.string(),
        nested: v.object({ n: v.number(), left: v.string() }),
      }),
      v.object({
        kind: v.picklist(["a", "b"]),
        nested: v.object({ n: bounded, right: v.boolean() }),
      }),
      v.object({ kind: v.picklist(["b", "c"]) }),
    ]),
  );
  assertEquals(value!.kind, "b");
  assertEquals(Object.keys(value!.nested).sort(), ["left", "n", "right"]);

  draw(
    v.intersect([
      v.pipe(v.string(), v.minLength(3)),
      v.pipe(v.string(), v.maxLength(4)),
    ]),
  );
  draw(
    v.intersect([
      v.date(),
      v.pipe(v.date(), v.minValue(new Date("2040-01-01"))),
    ]),
  );
  draw(
    v.intersect([
      v.array(v.object({ a: v.string() })),
      v.pipe(v.array(v.object({ b: v.number() })), v.minLength(2)),
    ]),
  );
  draw(
    v.intersect([
      v.object({ id: v.string() }),
      v.union([v.object({ a: v.number() }), v.object({ b: v.string() })]),
    ]),
  );
  draw(
    v.intersect([
      v.partial(v.object({ a: v.number() })),
      v.object({ a: v.number() }),
    ]),
  );
  draw(
    v.intersect([
      v.record(v.string(), v.unknown()),
      v.object({ a: v.number() }),
    ]),
  );
  assertThrows(
    () =>
      createMockGenerator(
        v.intersect([
          v.strictObject({ a: v.string() }),
          v.strictObject({ b: v.string() }),
        ]),
      ).generate(),
    MockGenerationError,
  );
});

test("an intersection draws the options that its other sides accept", () => {
  const choice = v.variant("t", [
    v.object({ t: v.literal("a"), x: v.string() }),
    v.object({ t: v.literal("b"), y: v.string() }),
    v.object({ t: v.picklist(["b", "c"]), z: v.string() }),
  ]);
  const chosen = draw(v.intersect([choice, v.object({ t: v.literal("b") })]));
  assert(chosen.every((value) => value.t === "b"));
  assert(chosen.some((value) => "y" in value));
  assert(chosen.some((value) => "z" in value));

  const { string, number, object, union } = v;
  const either = union([object({ k: string() }), object({ k: number() })]);
  draw(v.intersect([either, object({ k: string(), z: string() })]));
  draw(v.intersect([union([string(), number(), v.null()]), string()]));
  // Only drawing tells which options have a value in common.
  const long = v.pipe(string(), v.minLength(9));
  const short = v.pipe(string(), v.maxLength(3));
  const sizes = union([object({ k: long }), object({ k: short })]);
  draw(v.intersect([sizes, object({ k: short })]));
});

test("an intersection is empty when all its sides may be", () => {
  const text = v.nullable(v.string());
  const values = draw(v.intersect([text, v.nullable(v.string())]));
  assert(values.includes(null) && values.some((x) => typeof x === "string"));
  // Nothing else suits both.
  const nothing = v.intersect([text, v.nullable(v.number())]);
  assert(draw(nothing).every((value) => value === null));
  const entries = v.intersect([
    v.object({ k: text }),
    v.object({ k: v.nullable(v.number()) }),
  ]);
  assert(draw(entries).every(({ k }) => k === null));
  const present = draw(v.nonNullable(v.intersect([text, text])));
  assert(present.every((value) => typeof value === "string"));
  assert(!draw(v.intersect([text, v.string()])).includes(null as never));
});

test("a strict side of an intersection drops what the others can omit", () => {
  const schema = v.intersect([
    v.strictObject({ a: v.string() }),
    v.object({ a: v.string(), b: v.optional(v.string()) }),
  ]);
  assert(draw(schema).every((value) => !("b" in value)));
});

test("an intersection with a record has entries that no side declares", () => {
  const total = v.object({ total: v.number() });
  const sizes = (key: v.GenericSchema<string>, min: number, max: number) => {
    const record = v.record(key, v.number());
    const schema = v.intersect([
      v.pipe(record, v.minEntries(min), v.maxEntries(max)),
      total,
    ]);
    const generator = createMockGenerator(schema, { faker: { seed: 1 } });
    const values = generator.generateMany(100);
    for (const value of values) v.parse(schema, value);
    return new Set(values.map((value) => Object.keys(value).length));
  };
  assertEquals([...sizes(v.string(), 0, 9)].sort(), [1, 2, 3, 4]);
  assertEquals([...sizes(v.string(), 6, 9)], [6]);
  assertEquals([...sizes(v.string(), 0, 1)], [1]);
  assertEquals([...sizes(v.picklist(["total", "a", "b"]), 3, 3)], [3]);
  assertEquals([...sizes(v.pipe(v.string(), v.startsWith("t")), 0, 9)], [1]);
});

test("an entry is not left out for a default that its pipe refuses", () => {
  const name = v.pipe(v.optional(v.string(), ""), v.nonEmpty());
  const entries = Object.fromEntries([..."abcdefgh"].map((key) => [key, name]));
  for (let seed = 0; seed < 100; seed++) {
    const value = createMockGenerator(v.object(entries), {
      faker: { seed },
    }).generate();
    assert(Object.values(value).every((text) => text !== ""));
  }
});

test("mapItems() keeps the length that a later action asks for", () => {
  const items = v.pipe(
    v.array(v.string()),
    v.mapItems((item) => item),
    v.length(50),
  );
  assertEquals(createMockGenerator(items).generate().length, 50);
});

test("an entry only one side of an intersection declares can be missing", () => {
  const some = v.object({ d: v.optional(v.string()) });
  // No string is a number: `d` is never there.
  const clashing = draw(
    v.intersect([some, v.record(v.string(), v.number())]) as v.GenericSchema,
  );
  assert(clashing.every((value) => !Object.hasOwn(value as object, "d")));
  const matching = [
    ...draw(v.intersect([some, v.record(v.string(), v.string())])),
    ...draw(v.intersect([some, v.objectWithRest({}, v.string())])),
  ];
  assert(matching.some((value) => "d" in value));
  assert(matching.some((value) => !("d" in value)));
});

test("an intersection with entries named like members of Object.prototype", () => {
  const other = v.object({ b: v.string() });
  // Not `constructor`: valibot itself refuses to merge an object with one.
  for (const name of ["toString", "valueOf"]) {
    const named = v.object({ [name]: v.string() });
    for (const value of draw(v.intersect([named, other]), 10)) {
      assertEquals(Object.keys(value).sort(), ["b", name].sort());
    }
  }
});

test("fake() on one side of an intersection is used", () => {
  const schema = v.intersect([
    v.pipe(
      v.object({ a: v.number() }),
      fake(() => ({ a: 7 })),
    ),
    v.object({ b: v.number() }),
  ]);
  for (const value of draw(schema, 10)) assertEquals(value.a, 7);
});

test("paths name record values by key, map and set items by rank", () => {
  const schema = v.object({
    record: v.record(v.literal("k"), v.object({ a: v.number() })),
    map: v.pipe(v.map(v.string(), v.number()), v.size(2)),
    set: v.pipe(v.set(v.string()), v.size(2)),
  });
  const paths = new Set<string>();
  createMockGenerator(schema, {
    resolve: ({ path }) => {
      paths.add(path);
      return SKIP;
    },
  }).generate();
  assertEquals(
    [...paths],
    [
      "",
      "record",
      "record.k",
      "record.k.a",
      "map",
      "map.0",
      "map.1",
      "set",
      "set.0",
      "set.1",
    ],
  );
});

test("items inherit the meaning of the nearest object entry", () => {
  const email = v.pipe(v.string(), v.email());
  const { emails, email: held } = createMockGenerator(
    v.object({
      // `emails` is no known name, `email` is.
      emails: v.object({ email: v.pipe(v.array(v.string()), v.length(3)) }),
      email: v.object({
        record: v.string(),
        "0": v.string(),
      }),
    }),
    { faker: { seed: 1 } },
  ).generate();
  assert(emails.email.every((item) => v.is(email, item)));
  assert(!v.is(email, held.record) && !v.is(email, held["0"]));

  const record = createMockGenerator(
    v.object({ email: v.record(v.literal("not a name"), v.string()) }),
  ).generate();
  assert(v.is(email, record.email["not a name"]));
});
