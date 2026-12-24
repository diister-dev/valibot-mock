/**
 * Intersections. An input has to suit every option, so drawing each option on
 * its own and merging the results only works when they have nothing in common:
 * the options are combined into ONE schema whenever their types allow it, and
 * otherwise the values of one are tried on the others.
 */
import * as v from "valibot";
import { eligibleOptions } from "./choices.ts";
import { getFakeGenerator } from "./fake.ts";
import type { PipeItem } from "./leaves.ts";
import { type Compile, run } from "./plan.ts";
import { isRecursive } from "./recursion.ts";
import {
  type AnySchema,
  entryNames,
  isAltering,
  isOmittable,
  layoutOf,
  lazyTarget,
  OBJECTS,
  WIDENING,
} from "./schema.ts";
import { failure, isPlainObject, MAY_OMIT, type State } from "./state.ts";

/** The schemas a value has to satisfy once every choice is made. */
interface Selection {
  parts: AnySchema[];
  /** Recursive lazy schemas gone through. */
  depth: number;
}

/** Wrappers and lazy schemas gone through before giving up on a selection. */
const MAX_STEPS = 200;

/** Replaces choices, wrappers and nested intersections by what they hold. */
function select(
  schemas: readonly AnySchema[],
  state: State,
  mode: number,
): Selection {
  const parts: AnySchema[] = [];
  let depth = 0;
  const pending = [...schemas].reverse();
  for (let step = 0; pending.length > 0; step++) {
    const schema = pending.pop();
    const { head } = layoutOf(schema);
    if (step > MAX_STEPS) {
      throw failure(state, "intersect", "its options nest without end");
    }
    if (getFakeGenerator(schema) !== null) parts.push(schema);
    else if (head.type === "intersect")
      pending.push(...[...head.options].reverse());
    else if (head.type === "union" || head.type === "variant") {
      const options = eligibleOptions(head.options, state, mode);
      if (options.length === 0) parts.push(schema);
      else pending.push(options[Math.floor(state.random() * options.length)]);
    } else if (WIDENING.has(head.type)) pending.push(head.wrapped);
    else if (head.type === "lazy" && head.getter.length === 0) {
      if (isRecursive(head)) depth++;
      pending.push(lazyTarget(head));
    } else parts.push(schema);
  }
  const telling = parts.filter(
    (part) => !UNINFORMATIVE.has(layoutOf(part).head.type),
  );
  return {
    parts: [...new Set(telling.length > 0 ? telling : parts)],
    depth,
  };
}

/** Schemas that tell nothing about the value: the final parse is their say. */
const UNINFORMATIVE = new Set(["any", "unknown", "custom"]);

/** Types whose values depend on their pipe alone. */
const PLAIN = new Set(["string", "number", "bigint", "boolean", "date"]);

/** One schema that stands for all the parts, or null when none can. */
function combine(parts: readonly AnySchema[]): AnySchema | null {
  const heads = parts.map((part) => layoutOf(part).head);
  const [first] = heads;
  if (parts.length === 1) return parts[0];
  if (parts.some((part) => getFakeGenerator(part) !== null)) return null;
  if (heads.every(({ type }) => OBJECTS.has(type) || type === "record")) {
    return combineObjects(heads);
  }
  const items = parts.map((part) => layoutOf(part).items);
  // What a part transforms is not what the next one receives.
  if (items.some((pipe) => pipe.some(isAltering))) return null;
  if (heads.some(({ type }) => type !== first.type)) return null;
  if (first.type === "array") {
    return piped(v.array(meet(heads.map(({ item }) => item))), items.flat());
  }
  return PLAIN.has(first.type) ? piped(first, items.flat()) : null;
}

function piped(head: AnySchema, items: readonly PipeItem[]): AnySchema {
  return v.pipe(head, ...(items as unknown as []));
}

/** The schema of a value every one of `schemas` accepts. */
function meet(schemas: readonly AnySchema[]): AnySchema {
  const distinct = [...new Set(schemas)];
  return distinct.length === 1 ? distinct[0] : v.intersect(distinct);
}

/** null: a strict object refuses the entries of another part. */
function combineObjects(heads: readonly AnySchema[]): AnySchema | null {
  const objects = heads.filter(({ type }) => type !== "record");
  const records = heads.filter(({ type }) => type === "record");
  if (objects.length === 0) {
    return v.record(
      meet(records.map(({ key }) => key)),
      meet(records.map(({ value }) => value)),
    );
  }
  const entries: Record<string, AnySchema> = {};
  for (const name of new Set(objects.flatMap(entryNames))) {
    const sides: AnySchema[] = records.map(({ value }) => value);
    for (const { type, entries: declared, rest } of objects) {
      if (name in declared) sides.push(declared[name]);
      else if (type === "strict_object") return null;
      else if (type === "object_with_rest") sides.push(rest);
    }
    entries[name] = meetEntries(sides);
  }
  return v.object(entries);
}

/** An entry can be left out when every part accepts to find it missing. */
function meetEntries(sides: AnySchema[]): AnySchema {
  const met = meet(sides);
  if (isOmittable(met) || !sides.every(isOmittable)) return met;
  return v.exactOptional(met);
}

/** Selections of one intersection whose combined schema is kept. */
const MAX_KEPT = 64;

export const compileIntersect: Compile = (head, _items, compiler) => {
  const options = head.options as AnySchema[];
  const combined = createCombiner();
  return {
    // How the outputs of the options merge is only known by parsing.
    proven: false,
    draw: (state, key, mode) => {
      if (options.length === 0) {
        throw failure(state, "intersect", "it has no option");
      }
      const inner = mode & ~MAY_OMIT;
      const { parts, depth } = select(options, state, inner);
      state.depth += depth;
      const value = drawParts(parts, combined, state, (schema) =>
        run(compiler.plan(schema, state), state, key, inner),
      );
      state.depth -= depth;
      return value;
    },
  };
};

type Combiner = (parts: readonly AnySchema[]) => AnySchema | null;

/** {@link combine}, once per selection: the plan of a schema is costly. */
function createCombiner(): Combiner {
  const kept: { parts: readonly AnySchema[]; schema: AnySchema | null }[] = [];
  return (parts) => {
    const known = kept.find(
      (entry) =>
        entry.parts.length === parts.length &&
        entry.parts.every((part, index) => part === parts[index]),
    );
    if (known !== undefined) return known.schema;
    const schema = combine(parts);
    if (kept.length >= MAX_KEPT) kept.shift();
    kept.push({ parts, schema });
    return schema;
  };
}

function drawParts(
  parts: readonly AnySchema[],
  combined: Combiner,
  state: State,
  draw: (schema: AnySchema) => unknown,
): unknown {
  const schema = combined(parts);
  if (schema !== null) return draw(schema);
  const faked = parts.filter((part) => getFakeGenerator(part) !== null);
  const others = parts.filter((part) => !faked.includes(part));
  if (faked.length > 0 && others.length > 0) {
    const values = [drawParts(others, combined, state, draw)];
    for (const part of faked) values.push(draw(part));
    if (values.every(isPlainObject)) return Object.assign({}, ...values);
  }
  // The values of one part may suit the others: the parse tells, and another
  // one is tried when they do not.
  return draw(parts[Math.floor(state.random() * parts.length)]);
}
