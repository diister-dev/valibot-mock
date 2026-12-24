/**
 * What a schema graph says about recursion before anything is drawn: which
 * lazy schemas come back to themselves, and how many of them a value needs.
 */
import * as v from "valibot";
import { getFakeGenerator } from "./fake.ts";
import { collectionBounds } from "./leaves.ts";
import {
  type AnySchema,
  CHOICES,
  entryNames,
  factsOf,
  isOmittable,
  isSchema,
  isUnchecked,
  layoutOf,
  NARROWING,
  OBJECTS,
  PLAIN,
  reaches,
  safeTarget,
  TUPLES,
  WIDENING,
} from "./schema.ts";
import {
  EMPTY_VALUES,
  NO_EMPTY,
  NO_NULL,
  NO_UNDEFINED,
  refusedBy,
} from "./state.ts";
import { accepts } from "./validate.ts";

/** Lazy schemas a value may need, one inside the other, before giving up. */
const MAX_HEIGHT = 24;
/**
 * New lazy schemas looked behind per question. A getter that builds another
 * schema on every call makes a graph without end.
 */
const MAX_TARGETS = 1000;
/** The height given to what was not wholly explored: worse than any other. */
const UNKNOWN_HEIGHT = MAX_HEIGHT + 1;

export interface Height {
  known: number | undefined;
  /** No value was found within this many lazy schemas, exclusive. */
  excluded: number;
}

/** How many new lazy schemas may still be looked behind; below 0, too many. */
interface Search {
  targets: number;
}

/**
 * The fewest lazy schemas a value of `schema` has to go through, one inside
 * the other: 0 when it needs none, `Infinity` when no value is finite.
 * `mode` tells which empty values are refused.
 */
export function heightOf(schema: AnySchema, mode = 0): number {
  const search: Search = { targets: MAX_TARGETS };
  const height = measure(schema, MAX_HEIGHT, mode & NO_EMPTY, search);
  return search.targets < 0 ? Math.min(height, UNKNOWN_HEIGHT) : height;
}

/** The height of `schema` if it is `limit` at most, `Infinity` otherwise. */
function measure(
  schema: AnySchema,
  limit: number,
  mode: number,
  search: Search,
): number {
  // What is not a schema fails when it is drawn, with a precise error.
  if (!isSchema(schema) || PLAIN.has(schema.type)) return 0;
  const heights = (factsOf(schema).heights ??= []);
  const record = (heights[mode] ??= { known: undefined, excluded: 0 });
  while (record.known === undefined && record.excluded <= limit) {
    // A schema that holds itself without a lazy one has no finite value on
    // that way: it is excluded while it is being examined.
    const height = record.excluded++;
    if (examine(schema, height, mode, search)) record.known = height;
    else if (search.targets < 0) {
      record.excluded = height;
      break;
    }
  }
  const { known } = record;
  return known !== undefined && known <= limit
    ? known
    : Number.POSITIVE_INFINITY;
}

/** Whether some value of `schema` needs no more than `height` lazy ones. */
function examine(
  schema: AnySchema,
  height: number,
  mode: number,
  search: Search,
): boolean {
  if (getFakeGenerator(schema) !== null) return true;
  const { head, items } = layoutOf(schema);
  const fits = (child: AnySchema, childMode = 0) =>
    measure(child, height, childMode, search) <= height;
  const { type } = head;
  if (OBJECTS.has(type)) {
    return entryNames(head).every((name) => {
      const entry = head.entries[name];
      return canBeMissing(entry) || fits(entry);
    });
  }
  if (TUPLES.has(type)) {
    return head.items.every((item: AnySchema) => fits(item));
  }
  if (WIDENING.has(type)) {
    return (
      emptyValuesOf(schema).some((value) => !refusedBy(mode, value)) ||
      fits(head.wrapped, mode)
    );
  }
  if (NARROWING.has(type)) return fits(head.wrapped, mode | refusalOf(type));
  if (CHOICES.has(type)) {
    return head.options.some((option: AnySchema) => fits(option, mode));
  }
  switch (type) {
    case "array":
      return collectionBounds(items, 0).min === 0 || fits(head.item);
    case "set":
      return collectionBounds(items, 0).min === 0 || fits(head.value);
    case "map":
    case "record":
      return (
        collectionBounds(items, 0).min === 0 ||
        (fits(head.key) && fits(head.value))
      );
    case "intersect":
      return (
        EMPTY_VALUES.some(
          (value) => !refusedBy(mode, value) && accepts(head, value),
        ) || head.options.every((option: AnySchema) => fits(option, NO_EMPTY))
      );
    case "lazy": {
      if (height === 0) return false;
      const target = safeTarget(head);
      if (target === undefined) return true;
      const isNew = factsOf(target).heights?.[mode] === undefined;
      if (isNew && --search.targets < 0) return false;
      return measure(target, height - 1, mode, search) < height;
    }
    case "null":
      return !refusedBy(mode, null);
    case "undefined":
    case "void":
      return !refusedBy(mode, undefined);
    default:
      return type !== "never";
  }
}

/** The empty values that a wrapper adds to those of the schema it holds. */
const ADDED: Record<string, readonly (null | undefined)[]> = {
  exact_optional: [],
  nullable: [null],
  nullish: [null, undefined],
};

/**
 * The empty values that a schema accepts for being wrapped, wherever it
 * stands. A default takes their place, and has to be valid too: for the
 * wrapper, and for all that follows it in the pipe.
 */
export function emptyValuesOf(
  schema: AnySchema,
): readonly (null | undefined)[] {
  const { head, items } = layoutOf(schema);
  const values = ADDED[head.type] ?? [undefined];
  return head.default === undefined && isUnchecked(items)
    ? values
    : values.filter((value) => accepts(schema, value));
}

/**
 * Whether an object accepts to find no value for an entry. A default fills in
 * for it, and has to be valid.
 */
export function canBeMissing(entry: AnySchema): boolean {
  if (!isOmittable(entry) || entry.default === undefined) {
    return isOmittable(entry);
  }
  try {
    return accepts(entry, v.getDefault(entry));
  } catch {
    // The default is a function of the user's.
    return false;
  }
}

/** The empty values a `non_*` wrapper refuses, as mode bits. */
export function refusalOf(type: string): number {
  if (type === "non_nullable") return NO_NULL;
  return type === "non_optional" ? NO_UNDEFINED : NO_EMPTY;
}

/** Whether the values of a lazy schema can hold values of that same schema. */
export function isRecursive(schema: AnySchema, target: AnySchema): boolean {
  return (factsOf(schema).recursive ??= reaches(
    target,
    (child) => child === schema || child === target,
  ));
}
