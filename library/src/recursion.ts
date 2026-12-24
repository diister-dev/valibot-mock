/**
 * What a schema graph says about recursion before anything is drawn: which
 * lazy schemas come back to themselves, and how many of them a value needs.
 */
import { getFakeGenerator } from "./fake.ts";
import { collectionBounds } from "./leaves.ts";
import {
  type AnySchema,
  entryNames,
  factsOf,
  isOmittable,
  layoutOf,
  NARROWING,
  OBJECTS,
  safeTarget,
  TUPLES,
  WIDENING,
} from "./schema.ts";
import { NO_NULL, NO_UNDEFINED, refusedBy } from "./state.ts";

/** Lazy schemas a value may need, one inside the other, before giving up. */
const MAX_HEIGHT = 24;
/**
 * Schemas visited per question. A getter that builds a new schema on every
 * call makes a graph without end.
 */
const MAX_VISITS = 1000;

export interface Height {
  known: number | undefined;
  /** No value was found within this many lazy schemas, exclusive. */
  excluded: number;
}

/**
 * The fewest lazy schemas a value of `schema` has to go through, one inside
 * the other: 0 when it needs none, `Infinity` when no value is finite.
 * `mode` tells which empty values are refused.
 */
export function heightOf(schema: AnySchema, mode = 0): number {
  const refused = mode & (NO_NULL | NO_UNDEFINED);
  const search = { visits: MAX_VISITS };
  for (let height = 0; height <= MAX_HEIGHT; height++) {
    if (fitsWithin(schema, height, refused, search)) return height;
  }
  return Number.POSITIVE_INFINITY;
}

function recordOf(schema: object, mode: number): Height {
  const heights = (factsOf(schema).heights ??= []);
  return (heights[mode] ??= { known: undefined, excluded: 0 });
}

/** Whether some value of `schema` needs no more than `height` lazy ones. */
function fitsWithin(
  schema: AnySchema,
  height: number,
  mode: number,
  search: { visits: number },
): boolean {
  // What is not a schema fails when it is drawn, with a precise error.
  if (typeof schema !== "object" || schema === null) return true;
  const record = recordOf(schema, mode);
  if (record.known !== undefined) return record.known <= height;
  if (height < record.excluded) return false;
  if (search.visits-- <= 0) return false;
  // A schema that holds itself without a lazy one has no finite value on
  // that way: it is excluded while it is being examined.
  record.excluded = height + 1;
  const fits = examine(schema, height, mode, search);
  if (fits) record.known = height;
  else if (search.visits <= 0) record.excluded = height;
  return fits;
}

function examine(
  schema: AnySchema,
  height: number,
  mode: number,
  search: { visits: number },
): boolean {
  if (getFakeGenerator(schema) !== null) return true;
  const { head, items } = layoutOf(schema);
  const fits = (child: AnySchema, childMode = 0) =>
    fitsWithin(child, height, childMode, search);
  const { type } = head;
  if (OBJECTS.has(type)) {
    return entryNames(head).every((name) => {
      const entry = head.entries[name];
      return isOmittable(entry) || fits(entry);
    });
  }
  if (TUPLES.has(type))
    return head.items.every((item: AnySchema) => fits(item));
  if (WIDENING.has(type)) {
    return (
      emptyValuesOf(type).some((value) => !refusedBy(mode, value)) ||
      fits(head.wrapped, mode)
    );
  }
  if (NARROWING.has(type)) return fits(head.wrapped, mode | refusalOf(type));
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
    case "union":
    case "variant":
      return head.options.some((option: AnySchema) => fits(option, mode));
    case "intersect":
      return head.options.every((option: AnySchema) => fits(option, mode));
    case "lazy": {
      if (height === 0) return false;
      const target = safeTarget(head);
      return (
        target === undefined || fitsWithin(target, height - 1, mode, search)
      );
    }
    case "null":
      return (mode & NO_NULL) === 0;
    case "undefined":
    case "void":
      return (mode & NO_UNDEFINED) === 0;
    default:
      return type !== "never";
  }
}

/** The empty values a wrapper accepts wherever it stands. */
export function emptyValuesOf(type: string): readonly (null | undefined)[] {
  if (type === "nullable") return [null];
  if (type === "nullish") return [null, undefined];
  return type === "exact_optional" ? [] : [undefined];
}

/** The empty values a `non_*` wrapper refuses, as mode bits. */
export function refusalOf(type: string): number {
  if (type === "non_nullable") return NO_NULL;
  return type === "non_optional" ? NO_UNDEFINED : NO_NULL | NO_UNDEFINED;
}

/** Whether the values of a lazy schema can hold values of that same schema. */
export function isRecursive(schema: AnySchema): boolean {
  const start = safeTarget(schema);
  if (start === undefined) return true;
  const seen = new Set<AnySchema>([schema, start]);
  const pending = childrenOf(start);
  while (pending.length > 0) {
    const child = pending.pop();
    if (typeof child !== "object" || child === null) continue;
    if (child === schema || child === start) return true;
    if (seen.has(child)) continue;
    if (seen.size >= MAX_VISITS) return true;
    seen.add(child);
    for (const next of childrenOf(child)) pending.push(next);
  }
  return false;
}

function childrenOf(schema: AnySchema): AnySchema[] {
  const { head } = layoutOf(schema);
  const { item, key, value, wrapped, rest } = head;
  const children: AnySchema[] = [item, key, value, wrapped, rest];
  if (head.entries) children.push(...(Object.values(head.entries) as []));
  if (
    head.type === "union" ||
    head.type === "variant" ||
    head.type === "intersect"
  ) {
    children.push(...head.options);
  }
  if (TUPLES.has(head.type)) children.push(...head.items);
  if (head.type === "lazy") children.push(safeTarget(head));
  return children;
}
