/**
 * Recursive schemas with the default options: values are finite and quick to
 * draw, and a schema that has none says so.
 */
import { test } from "node:test";
import * as v from "valibot";
import { createMockGenerator, MockGenerationError } from "../mod.ts";
import { heightOf } from "../src/recursion.ts";
import { assert, assertEquals, assertThrows } from "./+assert.ts";

type Schema = v.GenericSchema<any>;

const tree: Schema = v.object({
  value: v.string(),
  children: v.array(v.lazy(() => tree)),
});
const binary: Schema = v.object({
  value: v.number(),
  left: v.nullable(v.lazy(() => binary)),
  right: v.nullable(v.lazy(() => binary)),
});
const list: Schema = v.object({
  value: v.number(),
  next: v.optional(v.lazy(() => list)),
});
const menu: Schema = v.record(
  v.string(),
  v.lazy(() => menu),
);
const json: Schema = v.lazy(() =>
  v.union([
    v.string(),
    v.number(),
    v.boolean(),
    v.null(),
    v.array(json),
    v.record(v.string(), json),
  ]),
);
const condition: Schema = v.lazy(() =>
  v.union([
    v.object({ field: v.string() }),
    v.object({ and: v.array(condition) }),
    v.object({ or: v.array(condition) }),
  ]),
);
const expression: Schema = v.lazy(() =>
  v.variant("type", [
    v.object({ type: v.literal("number"), value: v.number() }),
    v.object({ type: v.literal("add"), a: expression, b: expression }),
    v.object({ type: v.literal("minus"), value: expression }),
  ]),
);
const author: Schema = v.object({ books: v.array(v.lazy(() => book)) });
const book: Schema = v.object({ author: v.optional(v.lazy(() => author)) });
const mapped: Schema = v.object({
  children: v.map(
    v.string(),
    v.lazy(() => mapped),
  ),
  others: v.set(v.lazy(() => mapped)),
});
/** Every node that is not a leaf needs two more. */
const forced: Schema = v.object({
  content: v.union([
    v.string(),
    v.pipe(v.array(v.lazy(() => forced)), v.minLength(2)),
  ]),
});
/** The refused empty cases of a wrapper are no way out. */
const wrapped: Schema = v.object({
  next: v.nullable(
    v.object({ node: v.nonNullable(v.nullable(v.lazy(() => wrapped))) }),
  ),
});
const checked: Schema = v.pipe(
  v.object({ value: v.number(), children: v.array(v.lazy(() => checked)) }),
  v.check((node) => node.value > 0),
);
const intersected: Schema = v.intersect([
  v.object({ id: v.string() }),
  v.object({ children: v.array(v.lazy(() => intersected)) }),
]);
/** The empty value has to be the choice of both sides at once. */
const sides: Schema = v.intersect([
  v.object({ child: v.nullable(v.lazy(() => sides)) }),
  v.object({ child: v.nullable(v.lazy(() => sides)), n: v.number() }),
]);
/** The type of the items is that of a schema later in their pipe. */
const piped: Schema = v.object({
  id: v.string(),
  children: v.array(
    v.pipe(
      v.unknown(),
      v.lazy(() => piped),
    ),
  ),
});
/** A getter that never returns the same schema twice. */
const fresh = (): Schema =>
  v.lazy(() => v.object({ children: v.array(fresh()) }));

const SCHEMAS: Record<string, Schema> = {
  tree,
  binary,
  list,
  menu,
  json,
  condition,
  expression,
  author,
  mapped,
  forced,
  wrapped,
  checked,
  intersected,
  "fresh getter": fresh(),
  "both sides of an intersection": sides,
  "an unknown piped into itself": piped,
};

function countNodes(value: unknown): number {
  if (typeof value !== "object" || value === null) return 1;
  const children =
    value instanceof Map || value instanceof Set
      ? [...value.values()]
      : Object.values(value);
  return children.reduce<number>((sum, child) => sum + countNodes(child), 1);
}

for (const [name, schema] of Object.entries(SCHEMAS)) {
  test(`recursive schema with default options: ${name}`, () => {
    let largest = 0;
    for (let seed = 0; seed < 100; seed++) {
      const value = createMockGenerator(schema, {
        faker: { seed },
      }).generate();
      assert(v.is(schema, value));
      largest = Math.max(largest, countNodes(value));
    }
    assert(largest > 1, "the recursion was never entered");
    assert(largest < 3000, `${largest} nodes`);
  });
}

test("large collections do not multiply from one level to the next", () => {
  const value = createMockGenerator(tree, {
    faker: { seed: 1 },
    defaultArrayMaxLength: 1000,
  }).generate();
  assert(countNodes(value) < 20_000, `${countNodes(value)} nodes`);
});

test("a lazy schema that is not recursive keeps its usual sizes", () => {
  const schema = v.lazy(() =>
    v.object({
      a: v.lazy(() =>
        v.object({
          b: v.lazy(() => v.object({ list: v.array(v.object({})) })),
        }),
      ),
    }),
  );
  const lengths = createMockGenerator(schema, { faker: { seed: 1 } })
    .generateMany(60)
    .map((value) => value.a.b.list.length);
  assert(Math.max(...lengths) > 5, `${Math.max(...lengths)}`);
});

test("a schema without any finite value throws at once", () => {
  const endless: Schema = v.object({ next: v.lazy(() => endless) });
  const error = assertThrows(
    () => createMockGenerator(endless).generate(),
    MockGenerationError,
    "no finite value",
  );
  assertEquals(error.path, "next");

  // As one option among others, it is simply not drawn.
  for (const value of createMockGenerator(
    v.union([endless, v.string()]),
  ).generateMany(20)) {
    assertEquals(typeof value, "string");
  }
});

test("a getter that throws is reported, and called again later", () => {
  let ready = false;
  const schema = v.object({
    late: v.lazy(() => {
      if (!ready) throw new Error("not ready");
      return v.string();
    }),
  });
  const generator = createMockGenerator(schema);
  const error = assertThrows(
    () => generator.generate(),
    MockGenerationError,
    "not ready",
  );
  assertEquals(error.path, "late");
  ready = true;
  assertEquals(typeof generator.generate().late, "string");
});

test("a getter that reads its argument gets values it accepts", () => {
  const schema = v.lazy((input: any) =>
    input?.type === "b"
      ? v.object({ type: v.literal("b"), b: v.string() })
      : v.object({ type: v.literal("a"), a: v.string() }),
  );
  assert(v.is(schema, createMockGenerator(schema).generate()));

  const contradictory = v.lazy(
    (input): v.GenericSchema =>
      typeof input === "string" ? v.number() : v.string(),
  );
  assertThrows(
    () => createMockGenerator(contradictory).generate(),
    MockGenerationError,
    "getter",
  );
});

test("an empty value refused all the way down is no way out", () => {
  const node: Schema = v.nullable(
    v.object({
      next: v.nonNullable(
        v.union([
          v.lazy(() => node),
          v.object({ r: v.nonNullable(v.lazy(() => node)) }),
        ]),
      ),
    }),
  );
  const start = performance.now();
  assertEquals(createMockGenerator(node).generate(), null);
  assert(performance.now() - start < 2000);
});

test("an empty value that a check refuses is no way out", () => {
  const node: Schema = v.union([
    v.string(),
    v.object({
      next: v.pipe(
        v.nullable(v.object({ node: v.lazy(() => node) })),
        v.check((value) => value !== null),
      ),
    }),
  ]);
  for (const value of createMockGenerator(node).generateMany(100)) {
    assert(v.is(node, value));
  }
});

test("branches without a value do not multiply from level to level", () => {
  // The sides of `both` have nothing in common, which only drawing tells.
  const word = v.pipe(v.custom<string>((x) => typeof x === "string"));
  const node: Schema = v.union([
    v.number(),
    v.object({
      a: v.optional(v.lazy(() => node)),
      both: v.intersect([v.set(word), v.lazy(() => node)]),
    }),
  ]);
  const start = performance.now();
  for (const value of createMockGenerator(node).generateMany(20)) {
    assertEquals(typeof value, "number");
  }
  assert(performance.now() - start < 5000);
});

test("large schemas are not taken for endless ones", () => {
  const fields = (count: number, name: string) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`${name}${i}`, v.string()]),
    );
  const wide = v.object({ a: v.lazy(() => v.object(fields(1001, "f"))) });
  assertEquals(
    Object.keys(createMockGenerator(wide).generate().a).length,
    1001,
  );

  const node: Schema = v.lazy(() =>
    v.variant("type", [
      ...Array.from({ length: 60 }, (_, i) =>
        v.object({
          ...fields(20, "f"),
          type: v.literal(`node${i}`),
          left: node,
          right: node,
        }),
      ),
      v.object({ type: v.literal("leaf") }),
    ]),
  );
  const types = createMockGenerator(node, { faker: { seed: 1 } })
    .generateMany(50)
    .map((value) => value.type);
  assert(new Set(types).size > 10, "only leaves are drawn");
});

test("a getter that returned nothing is called again later", () => {
  let target: Schema | undefined;
  const schema = v.object({ late: v.lazy(() => target as Schema) });
  const generator = createMockGenerator(schema);
  assertThrows(() => generator.generate(), MockGenerationError, "schema");
  target = v.string();
  assertEquals(typeof generator.generate().late, "string");
});

test("an entry whose default is refused is no way out", () => {
  const next = v.pipe(
    v.optional(
      v.lazy(() => node),
      "",
    ),
    v.check((value) => value !== ""),
  );
  const holder = v.object({ next });
  const node: Schema = v.union([v.string(), holder]);
  assertEquals(heightOf(holder), 1);
  for (const value of createMockGenerator(node).generateMany(100)) {
    assert(v.is(node, value));
  }
});
