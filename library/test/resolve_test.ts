/**
 * Locks the caller-side `resolve` hook: consulted at every node at any depth,
 * highest-precedence channel (resolve > fake() > semantics), SKIP falls
 * through to normal generation, and — unlike generate(overrides) — a resolved
 * value goes through the same v.safeParse gate as generated ones (invalid
 * injection throws, never passes silently).
 */
import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "./+assert.ts";
import * as v from "valibot";
import { createMockGenerator, fake, SKIP } from "../mod.ts";
import type { ResolveNode } from "../mod.ts";

const refId = v.pipe(v.string(), v.regex(/^user:[a-zA-Z0-9]+$/));

test("resolve — provides a value at a nested path, other fields still generated", () => {
  const schema = v.object({
    name: v.string(),
    owner: v.object({ ref: refId }),
  });
  const gen = createMockGenerator(schema, {
    faker: { seed: 1 },
    resolve: (node) => (node.path === "owner.ref" ? "user:existing42" : SKIP),
  });
  const doc = gen.generate();
  assertEquals(doc.owner.ref, "user:existing42");
  assert(typeof doc.name === "string" && doc.name.length >= 0);
});

test("resolve — SKIP everywhere is byte-identical to no hook (same seed)", () => {
  const schema = v.object({
    id: refId,
    tags: v.array(v.string()),
    n: v.number(),
  });
  const without = createMockGenerator(schema, {
    faker: { seed: 42 },
  }).generateMany(3);
  const withSkip = createMockGenerator(schema, {
    faker: { seed: 42 },
    resolve: () => SKIP,
  }).generateMany(3);
  assertEquals(without, withSkip);
});

test("resolve — reaches regex-carrying nodes and exposes the RegExp in schema.pipe", () => {
  // The gap this hook closes: semantics never fire on a regex-carrying
  // schema, and fake() requires owning the schema. The caller can detect
  // the constraint itself and inject a correlated id.
  let seenRegex: RegExp | null = null;
  const gen = createMockGenerator(v.object({ ref: refId }), {
    faker: { seed: 1 },
    resolve: (node) => {
      const pipe = (node.schema as { pipe?: { requirement?: unknown }[] }).pipe;
      const regex = pipe?.find((p) => p.requirement instanceof RegExp)
        ?.requirement as RegExp | undefined;
      if (regex) {
        seenRegex = regex;
        return "user:fromPool7";
      }
      return SKIP;
    },
  });
  assertEquals(gen.generate().ref, "user:fromPool7");
  assert(seenRegex !== null, "resolve never saw the RegExp in schema.pipe");
});

test("resolve — invalid value throws with the path, never passes silently", () => {
  const gen = createMockGenerator(v.object({ ref: refId }), {
    faker: { seed: 1 },
    resolve: (node) => (node.path === "ref" ? "not-a-ref" : SKIP),
  });
  const error = assertThrows(() => gen.generate(), Error);
  assert(
    error.message.includes('"ref"'),
    `path missing from: ${error.message}`,
  );
});

test("resolve — wins over fake() metadata", () => {
  const schema = v.object({
    name: v.pipe(
      v.string(),
      fake(() => "FROM_FAKE"),
    ),
  });
  const resolved = createMockGenerator(schema, {
    faker: { seed: 1 },
    resolve: (node) => (node.path === "name" ? "FROM_RESOLVE" : SKIP),
  }).generate();
  assertEquals(resolved.name, "FROM_RESOLVE");
  // And SKIP hands the node back to fake().
  const skipped = createMockGenerator(schema, {
    faker: { seed: 1 },
    resolve: () => SKIP,
  }).generate();
  assertEquals(skipped.name, "FROM_FAKE");
});

test("resolve — wins over the semantic tier", () => {
  const doc = createMockGenerator(v.object({ email: v.string() }), {
    faker: { seed: 1 },
    resolve: (node) => (node.path === "email" ? "pinned-not-an-email" : SKIP),
  }).generate();
  assertEquals(doc.email, "pinned-not-an-email");
});

test('resolve — root node is consulted with path ""', () => {
  const paths: string[] = [];
  createMockGenerator(v.object({ a: v.string() }), {
    faker: { seed: 1 },
    resolve: (node) => {
      paths.push(node.path);
      return SKIP;
    },
  }).generate();
  assert(
    paths.includes(""),
    `root not consulted, saw: ${JSON.stringify(paths)}`,
  );
  assert(paths.includes("a"));
});

test("resolve — a resolved object covers its whole subtree (children not visited)", () => {
  const visited: string[] = [];
  const doc = createMockGenerator(
    v.object({ owner: v.object({ ref: refId }) }),
    {
      faker: { seed: 1 },
      resolve: (node) => {
        visited.push(node.path);
        return node.path === "owner" ? { ref: "user:whole" } : SKIP;
      },
    },
  ).generate();
  assertEquals(doc.owner, { ref: "user:whole" });
  assert(
    !visited.includes("owner.ref"),
    "children of a resolved node must not be visited",
  );
});

test("resolve — node.faker is the generator's seeded instance (reproducible hooks)", () => {
  const pool = ["user:a1", "user:b2", "user:c3", "user:d4"];
  const pick = (node: ResolveNode) =>
    node.path === "ref"
      ? pool[node.faker.number.int({ min: 0, max: pool.length - 1 })]
      : SKIP;
  const schema = v.object({ ref: refId, other: v.string() });
  const a = createMockGenerator(schema, {
    faker: { seed: 5 },
    resolve: pick,
  }).generateMany(4);
  const b = createMockGenerator(schema, {
    faker: { seed: 5 },
    resolve: pick,
  }).generateMany(4);
  assertEquals(a, b);
  for (const row of a) assert(pool.includes(row.ref));
});

test("resolve — wrappers are offered before what they wrap, with the same path", () => {
  const offered: string[] = [];
  createMockGenerator(
    v.object({ a: v.nonOptional(v.optional(v.lazy(() => v.string()))) }),
    {
      resolve: ({ path, schema }) => {
        offered.push(`${path}:${(schema as { type: string }).type}`);
        return SKIP;
      },
    },
  ).generate();
  assertEquals(offered, [
    ":object",
    "a:non_optional",
    "a:optional",
    "a:lazy",
    "a:string",
  ]);
});

test("resolve — undefined sets an optional entry instead of leaving it out", () => {
  const schema = v.object({ a: v.optional(v.number()) });
  const doc = createMockGenerator(schema, {
    resolve: ({ path }) => (path === "a" ? undefined : SKIP),
  }).generate();
  assert("a" in doc);
  assertEquals(doc.a, undefined);
});

test("resolve — the constraints of nested pipes are laid out in schema.pipe", () => {
  const inner = v.pipe(v.string(), v.minLength(2));
  let types: string[] = [];
  const schema = v.pipe(v.pipe(inner, v.maxLength(9)), v.title("t"));
  createMockGenerator(schema, {
    resolve: (node) => {
      const { pipe } = node.schema as { pipe: { type: string }[] };
      types = pipe.map((item) => item.type);
      return SKIP;
    },
  }).generate();
  assertEquals(types, ["string", "min_length", "max_length", "title"]);
});

test("resolve — supplies values of types the generator does not know", () => {
  const schema = v.object({
    a: {
      ...v.string(),
      type: "surprise",
    } as unknown as v.GenericSchema<string>,
  });
  const doc = createMockGenerator(schema, {
    resolve: ({ path }) => (path === "a" ? "known" : SKIP),
  }).generate();
  assertEquals(doc.a, "known");
});

test("resolve — a branch that fails at one path is still tried at another", () => {
  const code = v.pipe(
    v.string(),
    v.check((text) => text === "CODE"),
  );
  const schema = v.pipe(v.array(v.optional(code)), v.length(8));
  const docs = createMockGenerator(schema, {
    faker: { seed: 1 },
    resolve: (node) =>
      node.path === "7" && (node.schema as { type: string }).type === "string"
        ? "CODE"
        : SKIP,
  }).generateMany(20);
  assert(docs.every((doc) => doc.slice(0, 7).every((x) => x === undefined)));
  assert(docs.some((doc) => doc[7] === "CODE"));
});

test("resolve — sees an intersection whole, then the fields of all its options", () => {
  const seen: string[] = [];
  const schema = v.intersect([
    v.object({ a: v.string() }),
    v.object({ b: v.number() }),
  ]);
  const value = createMockGenerator(v.object({ both: schema }), {
    resolve: ({ path, schema }) => {
      if (path.startsWith("both")) seen.push(`${path}:${(schema as any).type}`);
      return path === "both.b" ? 7 : SKIP;
    },
  }).generate();
  assertEquals(value.both.b, 7);
  // Not each option in turn: they are combined into one object.
  assertEquals(seen, [
    "both:intersect",
    "both:object",
    "both.a:string",
    "both.b:number",
  ]);
});
