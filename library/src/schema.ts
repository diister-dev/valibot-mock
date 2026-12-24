/**
 * Reads valibot's schema objects: the one place that knows how a pipe nests,
 * what a type holds and which transformations leave a value alone. Schemas are
 * taken to be immutable, and are never written to.
 */
import type { FakeGenerators } from "./fake.ts";
import type { PipeItem } from "./leaves.ts";
import type { Compiler, Plan } from "./plan.ts";
import type { Height } from "./recursion.ts";

/**
 * A valibot schema or a copy of one, whose fields depend on its type: the
 * boundary with valibot's internals.
 */
export type AnySchema = any;

export function isSchema(value: unknown): boolean {
  return (value as { kind?: unknown } | undefined)?.kind === "schema";
}

/** What was worked out about a schema, each part on first use. */
export interface Facts {
  layout?: Layout;
  fakes?: FakeGenerators;
  identity?: boolean | undefined;
  /** By set of refused empty values. */
  heights?: Height[];
  target?: AnySchema;
  /** The latest plans, one per compiler. */
  plans?: { compiler: Compiler; plan: Plan }[];
}

/**
 * One record per schema rather than one map per question: an entry of a weak
 * map is the costly part of analysing a schema that is used once.
 */
const facts = new WeakMap<object, Facts>();

export function factsOf(schema: AnySchema): Facts {
  let known = facts.get(schema);
  if (known === undefined) {
    known = {};
    facts.set(schema, known);
  }
  return known;
}

/** A schema with the pipes nested in its own laid out as one. */
export interface Layout {
  /** The schema that says what to draw. */
  head: AnySchema;
  /** Every item that applies to what the head accepts, in order. */
  items: readonly PipeItem[];
  /** The head as declared, then every item. */
  flat: readonly PipeItem[];
  /** See {@link unwrap}. */
  unwrapped?: AnySchema;
}

const NO_ITEMS: readonly PipeItem[] = [];

export function layoutOf(schema: AnySchema): Layout {
  if (!Array.isArray(schema.pipe)) {
    return { head: schema, items: NO_ITEMS, flat: NO_ITEMS };
  }
  return (factsOf(schema).layout ??= readLayout(schema));
}

function readLayout(schema: AnySchema): Layout {
  const flat = flatten(schema);
  const head = flat[0] as AnySchema;
  const start = ACCEPTS_ALL.has(head.type) ? laterHead(flat) : 0;
  return {
    head: flat[start],
    items: flat.filter((_, index) => index !== 0 && index !== start),
    flat,
  };
}

/** The schema as a `resolve` hook sees it: the constraints of nested pipes. */
export function unwrap(schema: AnySchema): unknown {
  const layout = layoutOf(schema);
  const { flat } = layout;
  if (flat.length === 0 || flat.length === schema.pipe.length) return schema;
  return (layout.unwrapped ??= { ...(flat[0] as object), pipe: flat });
}

/** Every item of a pipe, each nested pipe in the place of its schema. */
function flatten(schema: AnySchema): PipeItem[] {
  return (schema.pipe as AnySchema[]).flatMap((item) =>
    item.kind === "schema" && Array.isArray(item.pipe) ? flatten(item) : [item],
  );
}

const ACCEPTS_ALL = new Set(["any", "unknown"]);

/**
 * `pipe(unknown(), number())` says nothing with its head: the schema to draw
 * from is the first one that says something about the same value.
 */
function laterHead(flat: readonly PipeItem[]): number {
  for (let i = 1; i < flat.length; i++) {
    const item = flat[i]!;
    if (isAltering(item)) break;
    if (item.kind === "schema" && !ACCEPTS_ALL.has(item.type)) return i;
  }
  return 0;
}

/** Transformations that return the value they are given. */
const IDENTITIES = new Set(["brand", "flavor", "readonly", "guard"]);

/** Whether the item may return something else than the value it is given. */
export function isAltering({ kind, type }: PipeItem): boolean {
  return kind === "transformation" && !IDENTITIES.has(type);
}

/** Whether the item accepts every value: it only describes it. */
export function isInert({ kind, type }: PipeItem): boolean {
  return (
    kind === "metadata" ||
    (kind === "transformation" && type !== "guard" && IDENTITIES.has(type))
  );
}

export const OBJECTS = new Set([
  "object",
  "loose_object",
  "strict_object",
  "object_with_rest",
]);

export const TUPLES = new Set([
  "tuple",
  "loose_tuple",
  "strict_tuple",
  "tuple_with_rest",
]);

/** Schemas an object accepts to find no value for. */
const OMITTABLE = new Set(["optional", "nullish", "exact_optional"]);

export function isOmittable(schema: AnySchema): boolean {
  return OMITTABLE.has(schema?.type);
}

/** Wrappers that add an empty case, and those that remove one. */
export const WIDENING = new Set([
  "optional",
  "exact_optional",
  "undefinedable",
  "nullable",
  "nullish",
]);
export const NARROWING = new Set([
  "non_optional",
  "non_nullable",
  "non_nullish",
]);

const CONTAINERS = new Set([
  ...OBJECTS,
  ...TUPLES,
  ...WIDENING,
  ...NARROWING,
  "array",
  "record",
  "map",
  "set",
  "union",
  "variant",
  "intersect",
  "lazy",
]);

/** Whether the schema holds no other one. */
export function isScalar(schema: AnySchema): boolean {
  return !CONTAINERS.has(schema.type);
}

/** The keys valibot reads from `entries`, inherited ones included. */
export function entryNames(schema: AnySchema): string[] {
  const names: string[] = [];
  for (const name in schema.entries) names.push(name);
  return names;
}

/**
 * What the getter of a lazy schema returns, kept when it takes no argument:
 * it then cannot depend on the value, and a recursive schema would otherwise
 * rebuild its whole definition for every node. `undefined` for a getter that
 * reads the value.
 */
export function lazyTarget(schema: AnySchema): AnySchema | undefined {
  if (schema.getter.length > 0) return undefined;
  const known = factsOf(schema);
  if (known.target !== undefined) return known.target;
  const target = schema.getter();
  if (isSchema(target)) known.target = target;
  return target;
}

/** A getter may not be ready yet, or throw: drawing will tell. */
export function safeTarget(schema: AnySchema): AnySchema | undefined {
  try {
    const target = lazyTarget(schema);
    return typeof target === "object" && target !== null ? target : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a pipe holds nothing but descriptions. */
export function isBare(schema: AnySchema): boolean {
  return layoutOf(schema).items.every(isInert);
}

/**
 * Every value a schema accepts, or null when it does not list them. Pipes are
 * not read: one that refuses some of the values has no list.
 */
export function domainOf(schema: AnySchema): readonly unknown[] | null {
  if (!isBare(schema)) return null;
  const { head } = layoutOf(schema);
  switch (head.type) {
    case "literal":
      return [head.literal];
    case "picklist":
    case "enum":
      return [...new Set(head.options as unknown[])];
    case "boolean":
      return [false, true];
    case "null":
      return [null];
    case "undefined":
    case "void":
      return [undefined];
    case "union": {
      const domains = (head.options as AnySchema[]).map(domainOf);
      return domains.includes(null)
        ? null
        : [...new Set(domains.flatMap((domain) => domain!))];
    }
    default:
      return null;
  }
}
