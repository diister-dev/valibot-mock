/** Schemas that hold others: objects, tuples, arrays, records, maps, sets. */
import { fillContents, readContents } from "./contents.ts";
import { isIdentity } from "./identity.ts";
import { collectionBounds, type PipeItem } from "./leaves.ts";
import {
  attempt,
  type Compile,
  type Compiler,
  FAILED,
  isHopeless,
  type Plan,
  recover,
  run,
} from "./plan.ts";
import { heightOf } from "./recursion.ts";
import {
  type AnySchema,
  domainOf,
  entryNames,
  isAltering,
  isInert,
  isOmittable,
  isScalar,
} from "./schema.ts";
import { normalizeSemanticKey } from "./semantics.ts";
import { ABSENT, failure, isTight, MAY_OMIT, type State } from "./state.ts";

/** Sizes drawn when the schema sets none, for collections without option. */
const FREE_SIZE = 5;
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
  /** Semantic key its value is drawn under. */
  key: string;
  mode: number;
  plan: (state: State) => Plan;
}

/** Defines an own property whatever its name: `__proto__` is a setter. */
function assign(target: object, name: string, value: unknown): void {
  if (name !== "__proto__") {
    (target as Record<string, unknown>)[name] = value;
    return;
  }
  Object.defineProperty(target, name, {
    value,
    configurable: true,
    enumerable: true,
    writable: true,
  });
}

export const compileObject: Compile = (head, items, compiler) => {
  const entries = entryNames(head).map(
    (name): Entry => ({
      name,
      key: normalizeSemanticKey(name),
      // An object sees `constructor` in any object: leaving that key out
      // hands Object.prototype's to its schema.
      mode:
        isOmittable(head.entries[name]) && !(name in Object.prototype)
          ? MAY_OMIT
          : 0,
      plan: compiler.child(head.entries[name]),
    }),
  );
  const drawRest =
    head.type === "object_with_rest" ? compileRest(head, compiler) : null;
  return {
    proven: isProven(items, NO_SIZES),
    draw: (state, key) => {
      const result: Record<string, unknown> = {};
      const { path } = state;
      const prefix = below(path);
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;
        state.path = prefix + entry.name;
        const value = run(entry.plan(state), state, entry.key, entry.mode);
        if (value !== ABSENT) assign(result, entry.name, value);
      }
      if (drawRest !== null) drawRest(result, state, key, prefix);
      state.path = path;
      return result;
    },
  };
};

function compileRest(head: AnySchema, compiler: Compiler) {
  const rest = compiler.child(head.rest);
  const max = Math.min(FREE_REST, compiler.defaults.defaultArrayMaxLength);
  const size = compileSize({ min: 0, max }, [head.rest]);
  return (
    result: Record<string, unknown>,
    state: State,
    key: string,
    prefix: string,
  ) => {
    for (let count = size(state); count > 0; count--) {
      const name = state.faker.lorem.word();
      if (name in head.entries || name in result || isDropped(name)) continue;
      state.path = prefix + name;
      const plan = rest(state);
      if (isHopeless(plan, state)) return;
      const value = attempt(plan, state, key, 0);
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
  const nested = children.some((child) => !child || !isScalar(child));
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

/** Transformations of an array that keep its length. */
const KEEP_LENGTH = new Set(["map_items", "sort_items"]);

/** The items of a pipe that constrain the size of what the head accepts. */
function sizing(items: readonly PipeItem[]): readonly PipeItem[] {
  const end = items.findIndex(
    (item) => isAltering(item) && !KEEP_LENGTH.has(item.type),
  );
  return end < 0 ? items : items.slice(0, end);
}

const LENGTHS = new Set([
  "length",
  "min_length",
  "max_length",
  "non_empty",
  "empty",
]);

export const compileArray: Compile = (head, items, compiler) => {
  const item = compiler.child(head.item);
  const contents = readContents(items, isIdentity(head.item));
  const bounds = collectionBounds(
    sizing(items),
    compiler.defaults.defaultArrayMaxLength,
  );
  if (contents?.needsItem) {
    bounds.min = Math.max(bounds.min, 1);
    bounds.max = Math.max(bounds.max, bounds.min);
  }
  const { min } = bounds;
  const size = compileSize(bounds, [head.item]);
  return {
    proven: isProven(items, LENGTHS) && min <= bounds.max,
    draw: (state, key) => {
      assertPossible(bounds, state, "array");
      const length = size(state);
      const result: unknown[] = [];
      if (length === 0) return result;
      const { path, depth, nesting } = state;
      const prefix = below(path);
      const plan = item(state);
      if (min === 0 && isHopeless(plan, state)) return result;
      try {
        if (contents !== null) {
          fillContents(contents, result, length, state, (index) => {
            state.path = prefix + index;
            return run(plan, state, key, 0);
          });
        } else {
          for (let i = 0; i < length; i++) {
            state.path = prefix + i;
            result.push(run(plan, state, key, 0));
          }
        }
      } catch (error) {
        // The items drawn so far do when there are enough of them.
        if (result.length < min) throw error;
        recover(error, state, plan, path, depth, nesting);
      }
      state.path = path;
      return result;
    },
  };
};

export const compileTuple: Compile = (head, items, compiler) => {
  const plans = (head.items as AnySchema[]).map(compiler.child);
  const hasRest = head.type === "tuple_with_rest";
  const rest = hasRest ? compiler.child(head.rest) : null;
  const count = plans.length;
  const free = Math.min(FREE_REST, compiler.defaults.defaultArrayMaxLength);
  const bounds = collectionBounds(sizing(items), count + free);
  const restBounds = {
    min: Math.max(0, bounds.min - count),
    max: Math.max(0, bounds.max - count),
  };
  const size = hasRest ? compileSize(restBounds, [head.rest]) : () => 0;
  return {
    // The length of a tuple without rest is the schema's: a pipe that
    // refuses it is left to the parse.
    proven: isProven(items, NO_SIZES),
    draw: (state, key) => {
      const { path } = state;
      const prefix = below(path);
      const result: unknown[] = [];
      for (let i = 0; i < count; i++) {
        state.path = prefix + i;
        result.push(run(plans[i]!(state), state, key, 0));
      }
      if (rest !== null) {
        const length = count + size(state);
        for (let i = count; i < length; i++) {
          state.path = prefix + i;
          const optional = i - count >= restBounds.min;
          const value = (optional ? attempt : run)(rest(state), state, key, 0);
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

/**
 * Grows a collection of distinct members up to a size. A short list of
 * possible members is completed from the list: drawing the last missing one
 * at random could take forever.
 */
function grow(
  state: State,
  { min, size }: { min: number; size: number },
  domain: readonly unknown[] | null,
  count: () => number,
  has: (member: unknown) => boolean,
  draw: () => unknown,
  add: (member: unknown) => void,
): void {
  const { maxAttempts } = state.options;
  const target = domain === null ? size : Math.min(size, domain.length);
  let duplicates = 0;
  while (count() < target) {
    let member = draw();
    if (has(member)) {
      duplicates++;
      if (domain !== null && duplicates > PATIENCE) {
        const missing = domain.filter((value) => !has(value));
        if (missing.length === 0) return;
        member = missing[Math.floor(state.random() * missing.length)];
      } else if (duplicates <= (count() < min ? maxAttempts : PATIENCE)) {
        continue;
      } else return;
    }
    duplicates = 0;
    add(member);
  }
}

const SIZES = new Set(["size", "min_size", "max_size"]);
const ENTRIES = new Set(["entries", "min_entries", "max_entries"]);

interface Collection<T> {
  type: string;
  /** What makes a member distinct: the key, or the item of a set. */
  member: AnySchema;
  value: AnySchema | null;
  sizes: ReadonlySet<string>;
  /** Fewest members drawn when the schema leaves it open. */
  freeMin: number;
  create: () => T;
  count: (target: T) => number;
  has: (target: T, member: unknown) => boolean;
  add: (target: T, member: unknown, value: unknown) => void;
  /** The last segment of the path of a value. */
  segment: (target: T, member: unknown) => string;
}

/** What maps, sets and records share: a size, and members told apart. */
function compileCollection<T>(
  collection: Collection<T>,
  items: readonly PipeItem[],
  compiler: Compiler,
) {
  const { type, member, sizes, create, count, has, add, segment } = collection;
  const memberPlan = compiler.child(member);
  const valuePlan =
    collection.value === null ? null : compiler.child(collection.value);
  const children = valuePlan === null ? [member] : [member, collection.value];
  const { defaultArrayMaxLength } = compiler.defaults;
  const bounds = collectionBounds(
    sizing(items),
    Math.min(FREE_SIZE, defaultArrayMaxLength),
  );
  const domain = domainOf(member)?.filter((one) => !has(create(), one)) ?? null;
  const smallest = Math.min(
    Math.max(bounds.min, collection.freeMin),
    bounds.max,
  );
  const drawSize = compileSize({ min: bounds.min, max: bounds.max }, children);
  const sized = items.some((item) => sizes.has(item.type));
  return {
    // Members that a transformation makes equal are lost when parsing.
    proven:
      isProven(items, sizes) &&
      bounds.min <= bounds.max &&
      (!sized || isIdentity(member)),
    draw: (state: State, key: string) => {
      assertPossible(bounds, state, type);
      const target = create();
      let size = drawSize(state);
      if (size < smallest && !isTight(state)) size = smallest;
      if (size === 0) return target;
      const { path, depth, nesting } = state;
      const prefix = below(path);
      const members = memberPlan(state);
      const values = valuePlan === null ? null : valuePlan(state);
      if (
        bounds.min === 0 &&
        (isHopeless(members, state) ||
          (values !== null && isHopeless(values, state)))
      ) {
        return target;
      }
      let current = members;
      try {
        grow(
          state,
          { min: bounds.min, size },
          state.options.resolve === null && members.fake === null
            ? domain
            : null,
          () => count(target),
          (one) => has(target, one),
          () => {
            current = members;
            state.path = values === null ? prefix + count(target) : path;
            return run(members, state, key, 0);
          },
          (one) => {
            let value: unknown;
            if (values !== null) {
              current = values;
              state.path = prefix + segment(target, one);
              value = run(values, state, key, 0);
            }
            add(target, one, value);
          },
        );
      } catch (error) {
        if (count(target) < bounds.min) throw error;
        recover(error, state, current, path, depth, nesting);
      }
      state.path = path;
      if (count(target) < bounds.min) {
        throw failure(
          state,
          type,
          `only ${count(target)} distinct members were found, ${bounds.min} are needed`,
        );
      }
      return target;
    },
  };
}

export const compileMap: Compile = (head, items, compiler) =>
  compileCollection<Map<unknown, unknown>>(
    {
      type: "map",
      member: head.key,
      value: head.value,
      sizes: SIZES,
      freeMin: 0,
      create: () => new Map(),
      count: (map) => map.size,
      has: (map, key) => map.has(key),
      add: (map, key, value) => map.set(key, value),
      segment: (map) => `${map.size}`,
    },
    items,
    compiler,
  );

export const compileSet: Compile = (head, items, compiler) =>
  compileCollection<Set<unknown>>(
    {
      type: "set",
      member: head.value,
      value: null,
      sizes: SIZES,
      freeMin: 0,
      create: () => new Set(),
      count: (set) => set.size,
      has: (set, item) => set.has(item),
      add: (set, item) => set.add(item),
      segment: (set) => `${set.size}`,
    },
    items,
    compiler,
  );

/** Keys valibot leaves out of what it parses, against prototype pollution. */
function isDropped(name: unknown): boolean {
  return name === "__proto__" || name === "prototype" || name === "constructor";
}

interface Entries {
  values: Record<string, unknown>;
  count: number;
}

export const compileRecord: Compile = (head, items, compiler) => {
  const { proven, draw } = compileCollection<Entries>(
    {
      type: "record",
      member: head.key,
      value: head.value,
      sizes: ENTRIES,
      freeMin: 1,
      create: () => ({ values: {}, count: 0 }),
      count: (record) => record.count,
      // The keys of an object are strings: any other one would be parsed as
      // another value than the one drawn.
      has: ({ values }, key) =>
        typeof key !== "string" || isDropped(key) || Object.hasOwn(values, key),
      add: (record, key, value) => {
        record.values[key as string] = value;
        record.count++;
      },
      segment: (_, key) => key as string,
    },
    items,
    compiler,
  );
  return { proven, draw: (state, key) => draw(state, key).values };
};
