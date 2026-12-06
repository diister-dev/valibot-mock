/**
 * A recursive schema (a lazy schema reached through a union, a record or an
 * optional field) is generated to a bounded depth: past it, every choice
 * takes the branch that stops recursing. Without the bound a record of
 * unions branching back into itself overflowed the call stack.
 */
import { test } from "node:test";
import { assert, assertEquals } from "./+assert.ts";
import * as v from "valibot";
import { createMockGenerator } from "../mod.ts";

type Selection = { [field: string]: true | Selection };
const SelectionSchema: v.GenericSchema<Selection> = v.record(
  v.pipe(v.string(), v.maxLength(20)),
  v.union([v.literal(true), v.lazy(() => SelectionSchema)]),
);

function depthOf(value: unknown): number {
  if (typeof value !== "object" || value === null) return 0;
  return 1 + Math.max(0, ...Object.values(value).map(depthOf));
}

test("recursion depth — a record of unions branching back into itself is generated without overflowing", () => {
  const generator = createMockGenerator(v.object({ fields: SelectionSchema }), {
    faker: { seed: 7 },
  });
  for (let draw = 0; draw < 200; draw++) {
    const value = generator.generate();
    assert(v.is(v.object({ fields: SelectionSchema }), value));
  }
});

test("recursion depth — the bound is an option, and no value nests deeper than it allows", () => {
  for (const maxRecursionDepth of [0, 2, 5]) {
    const generator = createMockGenerator(SelectionSchema, {
      faker: { seed: 11 },
      maxRecursionDepth,
    });
    const deepest = Math.max(
      ...Array.from({ length: 100 }, () => depthOf(generator.generate())),
    );
    assert(
      deepest <= maxRecursionDepth + 1,
      `depth ${deepest} for a bound of ${maxRecursionDepth}`,
    );
  }
});

type Tree = {
  label: string;
  children?: Tree[] | undefined;
  parent?: Tree | null | undefined;
};
const TreeSchema: v.GenericSchema<Tree> = v.object({
  label: v.pipe(v.string(), v.maxLength(10)),
  children: v.optional(v.array(v.lazy(() => TreeSchema))),
  parent: v.optional(v.nullable(v.lazy(() => TreeSchema))),
});

test("recursion depth — optional, nullable and array paths stop at the bound with their shortest valid value", () => {
  const generator = createMockGenerator(TreeSchema, {
    faker: { seed: 3 },
    maxRecursionDepth: 1,
  });
  for (let draw = 0; draw < 100; draw++) {
    const tree = generator.generate();
    assert(v.is(TreeSchema, tree));
    for (const child of tree.children ?? []) {
      for (const grandChild of child.children ?? [])
        assertEquals(
          [grandChild.children ?? [], grandChild.parent ?? null],
          [[], null],
        );
    }
  }
});
