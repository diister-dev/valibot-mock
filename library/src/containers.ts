/** Schemas that hold others: objects, tuples, arrays, records, maps, sets. */
import { shapeOf } from "./coherence.ts";
import { fillContents, readContents } from "./contents.ts";
import { isIdentity } from "./identity.ts";
import { collectionBounds } from "./leaves.ts";
import {
  attempt,
  type Compile,
  type Compiled,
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
  isAltering,
  isInert,
  isScalar,
  layoutOf,
  type PipeItem,
} from "./schema.ts";
import { type Key, UNNAMED, unlinked } from "./semantics.ts";
import {
  ABSENT,
  assign,
  failure,
  isPassedOver,
  isTight,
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

/**
 * Whether values drawn with the right size pass the whole pipe. What a
 * transformation returns is only judged by parsing it.
 */
function isProven(
  items: readonly PipeItem[],
  sizes: ReadonlySet<string>,
): boolean {
  let altered = false;
  for (const item of items) {
    if (isInert(item)) continue;
    if (isAltering(item)) altered = true;
    else if (altered || !sizes.has(item.type)) return false;
  }
  return true;
}

const NO_SIZES: ReadonlySet<string> = new Set();

interface Entry {
  name: string;
  mode: number;
  schema: AnySchema;
  /** Made on first use. */
  plan: Plan | undefined;
}

export const compileObject: Compile = (head, items, compiler) => {
  const { names, modes, keysUnder, relations } = shapeOf(head);
  const entries = names.map(
    (name, index): Entry => ({
      name,
      mode: modes[index]!,
      schema: head.entries[name],
      plan: undefined,
    }),
  );
  /** Where entries are not drawn in the order the schema declares them. */
  const blank: Record<string, unknown> = {};
  for (const name of names) assign(blank, name, undefined);
  const drawRest =
    head.type === "object_with_rest" ? compileRest(head, compiler) : null;
  return {
    proven: isProven(items, NO_SIZES),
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
        else if (!isOrdered) delete result[entry.name];
      }
      if (drawRest !== null) drawRest(result, state, unlinked(key), prefix);
      state.path = path;
      return result;
    },
  };
};

function compileRest(head: AnySchema, compiler: Compiler) {
  const max = Math.min(FREE_REST, compiler.defaults.defaultArrayMaxLength);
  const size = compileSize({ min: 0, max }, [head.rest]);
  let rest: Plan | undefined;
  return (
    result: Record<string, unknown>,
    state: State,
    key: Key,
    prefix: string,
  ) => {
    for (let count = size(state); count > 0; count--) {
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
    return limit === min
      ? min
      : min + Math.floor(state.random() * (limit - min + 1));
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

const LENGTHS = new Set([
  "length",
  "min_length",
  "max_length",
  "non_empty",
  "empty",
]);

export const compileArray: Compile = (head, items, compiler) => {
  const contents = readContents(items, head.item);
  const { defaultArrayMaxLength } = compiler.defaults;
  const bounds = collectionBounds(items, defaultArrayMaxLength);
  if (contents?.needsItem) {
    bounds.min = Math.max(bounds.min, 1);
    bounds.max = Math.max(bounds.max, bounds.min);
  }
  const { min } = bounds;
  const size = compileSize(bounds, [head.item]);
  let item: Plan | undefined;
  return {
    proven: isProven(items, LENGTHS) && min <= bounds.max,
    draw: (state, key) => {
      assertPossible(bounds, state, "array");
      const length = size(state);
      const result: unknown[] = [];
      if (length === 0) return result;
      const { path, depth, nesting } = state;
      const prefix = below(path);
      const under = unlinked(key);
      const plan = (item ??= compiler.plan(head.item, state));
      if (min === 0 && isPassedOver(state, plan)) return result;
      try {
        if (contents !== null) {
          fillContents(contents, result, length, state, under, (index, key) => {
            state.path = prefix + index;
            return run(plan, state, key, 0);
          });
        } else {
          for (let i = 0; i < length; i++) {
            state.path = prefix + i;
            result.push(run(plan, state, under, 0));
          }
        }
      } catch (error) {
        // The items drawn so far do when there are enough of them.
        if (result.length < min) throw error;
        recover(error, state, plan, { path, depth, nesting });
      }
      if (result.length > 0) succeed(state, plan);
      state.path = path;
      return result;
    },
  };
};

export const compileTuple: Compile = (head, items, compiler) => {
  const count: number = head.items.length;
  const hasRest = head.type === "tuple_with_rest";
  const free = Math.min(FREE_REST, compiler.defaults.defaultArrayMaxLength);
  const bounds = collectionBounds(items, count + free);
  const restBounds = {
    min: Math.max(0, bounds.min - count),
    max: Math.max(0, bounds.max - count),
  };
  const size = compileSize(restBounds, hasRest ? [head.rest] : []);
  const plans: Plan[] = [];
  let rest: Plan | undefined;
  return {
    // The length of a tuple without rest is the schema's: a pipe that
    // refuses it is left to the parse.
    proven: isProven(items, NO_SIZES),
    draw: (state, key) => {
      const { path } = state;
      const prefix = below(path);
      const under = unlinked(key);
      const result: unknown[] = [];
      for (let i = 0; i < count; i++) {
        state.path = prefix + i;
        const plan = (plans[i] ??= compiler.plan(head.items[i], state));
        result.push(run(plan, state, under, 0));
      }
      if (hasRest) {
        rest ??= compiler.plan(head.rest, state);
        const length = count + size(state);
        for (let i = count; i < length; i++) {
          state.path = prefix + i;
          const optional = i - count >= restBounds.min;
          const value = (optional ? attempt : run)(rest, state, under, 0);
          if (value === FAILED) break;
          result.push(value);
        }
      }
      state.path = path;
      return result;
    },
  };
};

/** Consecutive duplicates that end a collection which is large enough. */
const PATIENCE = 20;
/** The same before what the name of a member suggests is taken for used up. */
const MAX_NAMED = 5;

interface Collection {
  type: string;
  /** What makes a member distinct: the key, or the item of a set. */
  member: AnySchema;
  /** `null` for a set. */
  value: AnySchema | null;
  /** The actions that bound its size. */
  sizes: ReadonlySet<string>;
  /** Fewest members drawn when the schema leaves it open. */
  freeMin: number;
  /** Whether a value can be a member. */
  takes: (member: unknown) => boolean;
}

/** What maps, sets and records share: a size, and members told apart. */
function compileCollection(
  { type, member, value, sizes, freeMin, takes }: Collection,
  items: readonly PipeItem[],
  compiler: Compiler,
): Compiled {
  const bounds = collectionBounds(
    items,
    compiler.defaults.defaultCollectionMaxSize,
  );
  const domain = domainOf(member)?.filter(takes) ?? null;
  const smallest = Math.min(Math.max(bounds.min, freeMin), bounds.max);
  const drawSize = compileSize(
    bounds,
    value === null ? [member] : [member, value],
  );
  const sized = items.some((item) => sizes.has(item.type));
  let memberPlan: Plan | undefined;
  let valuePlan: Plan | undefined;
  return {
    // Members that a transformation makes equal are lost when parsing.
    proven:
      isProven(items, sizes) &&
      bounds.min <= bounds.max &&
      (!sized || isIdentity(member)),
    draw: (state, key) => {
      assertPossible(bounds, state, type);
      const drawn = value === null ? new Set() : new Map();
      let size = drawSize(state);
      if (size < smallest && !isTight(state)) size = smallest;
      if (size === 0) return drawn;
      const { path, depth, nesting, options } = state;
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
        return drawn;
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
            } else if (
              duplicates > (isShort ? options.maxAttempts : PATIENCE)
            ) {
              break;
            } else continue;
          }
          duplicates = 0;
          if (values === null) (drawn as Set<unknown>).add(one);
          else {
            current = values;
            state.path = prefix + (type === "record" ? one : drawn.size);
            const content = run(values, state, under, 0);
            (drawn as Map<unknown, unknown>).set(one, content);
          }
        }
      } catch (error) {
        if (drawn.size < bounds.min) throw error;
        recover(error, state, current, { path, depth, nesting });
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
      return drawn;
    },
  };
}

const SIZES = new Set(["size", "min_size", "max_size"]);
const ENTRIES = new Set(["entries", "min_entries", "max_entries"]);

export const compileMap: Compile = (head, items, compiler) =>
  compileCollection(
    {
      type: "map",
      member: head.key,
      value: head.value,
      sizes: SIZES,
      freeMin: 0,
      takes: () => true,
    },
    items,
    compiler,
  );

export const compileSet: Compile = (head, items, compiler) =>
  compileCollection(
    {
      type: "set",
      member: head.value,
      value: null,
      sizes: SIZES,
      freeMin: 0,
      takes: () => true,
    },
    items,
    compiler,
  );

/** Keys valibot leaves out of what it parses, against prototype pollution. */
function isDropped(name: unknown): boolean {
  return name === "__proto__" || name === "prototype" || name === "constructor";
}

export const compileRecord: Compile = (head, items, compiler) => {
  const { proven, draw } = compileCollection(
    {
      type: "record",
      member: head.key,
      value: head.value,
      sizes: ENTRIES,
      freeMin: 1,
      // The keys of an object are strings: any other one would be parsed as
      // another value than the one drawn.
      takes: (key) => typeof key === "string" && !isDropped(key),
    },
    items,
    compiler,
  );
  return {
    proven,
    draw: (state, key, mode) => {
      const members = draw(state, key, mode) as Map<string, unknown>;
      const record: Record<string, unknown> = {};
      for (const [name, content] of members) record[name] = content;
      return record;
    },
  };
};
