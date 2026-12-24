/** Schemas that hold others: objects, tuples, arrays, records, maps, sets. */
import { keysOf, relate } from "./coherence.ts";
import { fillContents, readContents } from "./contents.ts";
import { isIdentity } from "./identity.ts";
import { collectionBounds } from "./leaves.ts";
import { omit } from "./links.ts";
import {
  attempt,
  type Compile,
  type Compiler,
  FAILED,
  type Plan,
  run,
} from "./plan.ts";
import { pickOne } from "./random.ts";
import { heightOf } from "./recursion.ts";
import {
  type AnySchema,
  domainOf,
  entryNames,
  isAltering,
  isInert,
  isOmittable,
  isScalar,
  layoutOf,
  type PipeItem,
  setOf,
} from "./schema.ts";
import { type Key, UNNAMED, unlinked } from "./semantics.ts";
import {
  ABSENT,
  assign,
  failure,
  isPassedOver,
  isTight,
  MAY_OMIT,
  recover,
  type State,
  succeed,
} from "./state.ts";

/** Entries or items drawn for the rest of an object or a tuple. */
const FREE_REST = 3;

/** `path` as the prefix of what is below it. */
function below(path: string): string {
  return path === "" ? "" : `${path}.`;
}

/** The actions about a size, which values are drawn with. */
const SIZES = setOf(
  "length min_length max_length non_empty empty size min_size max_size " +
    "entries min_entries max_entries",
);

/**
 * Whether the values drawn pass the whole pipe, given that they are `sized` or
 * not as it asks. What a transformation returns is only judged by parsing it.
 */
function isProven(items: readonly PipeItem[], sized: boolean): boolean {
  let altered = false;
  for (const item of items) {
    if (isInert(item)) continue;
    if (isAltering(item)) altered = true;
    else if (altered || !sized || !SIZES.has(item.type)) return false;
  }
  return true;
}

interface Entry {
  name: string;
  mode: number;
  schema: AnySchema;
  /** Made on first use. */
  plan: Plan | undefined;
}

export const compileObject: Compile = (head, items, compiler) => {
  const names = entryNames(head);
  const keysUnder = keysOf(names);
  const relations = relate(names);
  const entries = names.map((name): Entry => {
    const schema = head.entries[name];
    // An object sees `constructor` in any object: leaving that key out hands
    // Object.prototype's to its schema.
    const mayOmit = isOmittable(schema) && !(name in Object.prototype);
    return { name, schema, mode: mayOmit ? MAY_OMIT : 0, plan: undefined };
  });
  /** Where entries are not drawn in the order the schema declares them. */
  const blank: Record<string, unknown> = {};
  for (const name of names) assign(blank, name, undefined);
  const drawRest =
    head.type === "object_with_rest"
      ? compileRest(head, items, compiler)
      : null;
  return {
    proven: isProven(items, false),
    draw: (state, key) => {
      const { path } = state;
      const prefix = below(path);
      const keys = keysUnder(key, state.options.semantics);
      const linked = key === UNNAMED ? null : relations;
      const isOrdered = linked === null || linked.isDeclared;
      const result: Record<string, unknown> = isOrdered ? {} : { ...blank };
      for (let i = 0; i < entries.length; i++) {
        const index = linked === null ? i : linked.order[i]!;
        const entry = entries[index]!;
        state.path = prefix + entry.name;
        const plan = (entry.plan ??= compiler.plan(entry.schema, state));
        const own = keys[index]!;
        const under = linked === null ? own : linked.link(index, own, result);
        const value = run(plan, state, under, entry.mode);
        if (value !== ABSENT) assign(result, entry.name, value);
        else {
          if (!isOrdered) delete result[entry.name];
          if (state.trace !== null) omit(state.trace, result, entry.name);
        }
      }
      if (drawRest !== null) drawRest(result, state, unlinked(key), prefix);
      state.path = path;
      return result;
    },
  };
};

function compileRest(
  head: AnySchema,
  items: readonly PipeItem[],
  compiler: Compiler,
) {
  const bounds = collectionBounds(items, Number.POSITIVE_INFINITY);
  const max = Math.min(FREE_REST, compiler.defaults.defaultArrayMaxLength);
  const size = compileSize({ min: 0, max }, [head.rest]);
  let rest: Plan | undefined;
  return (
    result: Record<string, unknown>,
    state: State,
    key: Key,
    prefix: string,
  ) => {
    const { length } = Object.keys(result);
    const most = Math.min(size(state), bounds.max - length);
    for (let i = Math.max(most, bounds.min - length); i > 0; i--) {
      const name = state.faker.lorem.word();
      if (name in head.entries || name in result || isDropped(name)) continue;
      state.path = prefix + name;
      rest ??= compiler.plan(head.rest, state);
      if (isPassedOver(state, rest)) return;
      const value = attempt(rest, state, key, 0);
      if (value === FAILED) return;
      result[name] = value;
    }
  };
}

interface Bounds {
  min: number;
  max: number;
}

/**
 * Refusals up to which the next draws hold something: a check on the items of
 * a list would mostly be met by an empty one.
 */
const MAX_FILLED = 20;

/** Draws a size, smaller and smaller within recursive schemas. */
function compileSize(
  { min, max }: Bounds,
  children: AnySchema[],
): (state: State) => number {
  const nested = children.some(
    (child) => !child || !isScalar(layoutOf(child).head),
  );
  let recursive: boolean | undefined;
  return (state) => {
    let limit = max;
    if (nested && state.depth > 0) {
      recursive ??= children.some((child) => heightOf(child) > 0);
      limit =
        recursive && isTight(state)
          ? min
          : Math.max(min, Math.floor(max / 2 ** state.depth));
    }
    const { effort, depth } = state;
    const isFilled = effort > 0 && effort < MAX_FILLED && depth === 0;
    const least = isFilled && limit > 0 ? Math.max(min, 1) : min;
    return limit === least
      ? limit
      : least + Math.floor(state.random() * (limit - least + 1));
  };
}

function assertPossible({ min, max }: Bounds, state: State, type: string) {
  if (min > max) {
    throw failure(
      state,
      type,
      `its size is at least ${min} and at most ${max}`,
    );
  }
}

/** Arrays and tuples: some items of their own, then others all alike. */
export const compileList: Compile = (head, items, compiler) => {
  const isArray = head.type === "array";
  const own: readonly AnySchema[] = isArray ? [] : head.items;
  const others: AnySchema = isArray ? head.item : head.rest;
  const isFixed = !isArray && head.type !== "tuple_with_rest";
  const { defaultArrayMaxLength } = compiler.defaults;
  const bounds = collectionBounds(
    items,
    isArray
      ? defaultArrayMaxLength
      : own.length + Math.min(FREE_REST, defaultArrayMaxLength),
  );
  const contents = isArray ? readContents(items, others) : null;
  if (contents?.needsItem) {
    bounds.min = Math.max(bounds.min, 1);
    bounds.max = Math.max(bounds.max, bounds.min);
  }
  const min = isFixed ? own.length : Math.max(bounds.min, own.length);
  const max = isFixed ? min : Math.max(min, bounds.max);
  const size = compileSize({ min, max }, [others]);
  const plans: Plan[] = [];
  let rest: Plan | undefined;
  return {
    // The length of a tuple without rest is the schema's: a pipe that
    // refuses it is left to the parse.
    proven: isProven(items, isArray) && bounds.min <= bounds.max,
    draw: (state, key) => {
      assertPossible(bounds, state, head.type);
      const { path, depth, nesting, effort } = state;
      const prefix = below(path);
      const under = unlinked(key);
      const result: unknown[] = [];
      for (let i = 0; i < own.length; i++) {
        state.path = prefix + i;
        const plan = (plans[i] ??= compiler.plan(own[i], state));
        result.push(run(plan, state, under, 0));
      }
      state.path = path;
      const length = size(state);
      if (length === own.length) return result;
      const like = (rest ??= compiler.plan(others, state));
      if (min === own.length && isPassedOver(state, like)) return result;
      try {
        if (contents !== null) {
          fillContents(contents, result, length, state, under, (index, key) => {
            state.path = prefix + index;
            return run(like, state, key, 0);
          });
        } else {
          for (let i = own.length; i < length; i++) {
            state.path = prefix + i;
            result.push(run(like, state, under, 0));
          }
        }
      } catch (error) {
        // The items drawn so far do when there are enough of them.
        if (result.length < min) throw error;
        recover(error, state, like, { path, depth, nesting, effort });
      }
      if (result.length > own.length) succeed(state, like);
      state.path = path;
      return result;
    },
  };
};

/** Consecutive duplicates that end a collection which is large enough. */
const PATIENCE = 20;
/** The same before what the name of a member suggests is taken for used up. */
const MAX_NAMED = 5;

/** Maps, sets and records: a size, and members told apart. */
export const compileCollection: Compile = (head, items, compiler) => {
  const { type } = head;
  const isRecord = type === "record";
  /** What makes a member distinct: the key, or the item of a set. */
  const member: AnySchema = type === "set" ? head.value : head.key;
  const value: AnySchema | null = type === "set" ? null : head.value;
  // The keys of an object are strings: any other one would be parsed as
  // another value than the one drawn.
  const takes = (one: unknown) =>
    !isRecord || (typeof one === "string" && !isDropped(one));
  const bounds = collectionBounds(
    items,
    compiler.defaults.defaultCollectionMaxSize,
  );
  const domain = domainOf(member)?.filter(takes) ?? null;
  // An empty record is of little use where the schema leaves it open.
  const smallest = Math.min(Math.max(bounds.min, isRecord ? 1 : 0), bounds.max);
  const drawSize = compileSize(
    bounds,
    value === null ? [member] : [member, value],
  );
  const isSized = items.some((item) => SIZES.has(item.type));
  let memberPlan: Plan | undefined;
  let valuePlan: Plan | undefined;
  const fill = (
    drawn: Set<unknown> | Map<unknown, unknown>,
    state: State,
    key: Key,
  ): void => {
    let size = drawSize(state);
    if (size < smallest && !isTight(state)) size = smallest;
    if (size === 0) return;
    const { path, depth, nesting, effort, options } = state;
    const prefix = below(path);
    const under = unlinked(key);
    const members = (memberPlan ??= compiler.plan(member, state));
    const values =
      value === null ? null : (valuePlan ??= compiler.plan(value, state));
    if (
      bounds.min === 0 &&
      (isPassedOver(state, members) ||
        (values !== null && isPassedOver(state, values)))
    ) {
      return;
    }
    const isHooked = options.resolve !== null || members.fake !== null;
    const listed = isHooked ? null : domain;
    if (listed !== null) size = Math.min(size, listed.length);
    const isNew = (one: unknown) => takes(one) && !drawn.has(one);
    let current = members;
    let duplicates = 0;
    try {
      while (drawn.size < size) {
        current = members;
        state.path = values === null ? prefix + drawn.size : path;
        // There are only so many countries.
        const isNamed = duplicates < MAX_NAMED;
        let one = run(members, state, isNamed ? under : UNNAMED, 0);
        if (!isNew(one)) {
          duplicates++;
          const isShort = drawn.size < bounds.min;
          if (listed !== null && duplicates > PATIENCE) {
            // Drawing the last missing one at random could take forever.
            const missing = listed.filter(isNew);
            if (missing.length === 0) break;
            one = pickOne(state.random, missing);
          } else if (duplicates > (isShort ? options.maxAttempts : PATIENCE)) {
            break;
          } else continue;
        }
        duplicates = 0;
        if (values === null) (drawn as Set<unknown>).add(one);
        else {
          current = values;
          state.path = prefix + (isRecord ? one : drawn.size);
          const content = run(values, state, under, 0);
          (drawn as Map<unknown, unknown>).set(one, content);
        }
      }
    } catch (error) {
      if (drawn.size < bounds.min) throw error;
      recover(error, state, current, { path, depth, nesting, effort });
    }
    if (drawn.size > 0) {
      succeed(state, members);
      if (values !== null) succeed(state, values);
    }
    state.path = path;
    if (drawn.size < bounds.min) {
      throw failure(
        state,
        type,
        `only ${drawn.size} distinct members were found, ${bounds.min} are needed`,
      );
    }
  };
  return {
    // Members that a transformation makes equal are lost when parsing.
    proven:
      isProven(items, true) &&
      bounds.min <= bounds.max &&
      (!isSized || isIdentity(member)),
    draw: (state, key) => {
      assertPossible(bounds, state, type);
      const drawn = value === null ? new Set() : new Map();
      fill(drawn, state, key);
      return isRecord ? toRecord(drawn as Map<string, unknown>) : drawn;
    },
  };
};

/** Keys valibot leaves out of what it parses, against prototype pollution. */
function isDropped(name: unknown): boolean {
  return name === "__proto__" || name === "prototype" || name === "constructor";
}

function toRecord(members: Iterable<[string, unknown]>) {
  const record: Record<string, unknown> = {};
  for (const [name, content] of members) record[name] = content;
  return record;
}
