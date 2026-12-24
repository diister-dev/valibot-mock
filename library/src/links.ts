/**
 * What a check on a whole object or array depends on. It is an opaque
 * function, but it can be watched: the fields it reads are the ones that
 * decide of its answer.
 */
import type { Plan } from "./plan.ts";
import { type AnySchema, layoutOf, type PipeItem } from "./schema.ts";
import type { Key } from "./semantics.ts";
import { isPlainObject, type State } from "./state.ts";

/** The part of valibot's issues that is read here. */
export interface Issue {
  type: string;
  requirement?: unknown;
  input: unknown;
  path?: { key: unknown; input: unknown }[] | undefined;
}

/** The checks that apply to the value of a schema as a whole. */
export function itemsOf(schema: AnySchema): readonly PipeItem[] {
  const { head, items } = layoutOf(schema);
  return head.type === "intersect"
    ? [...(head.options as AnySchema[]).flatMap(itemsOf), ...items]
    : items;
}

/** Whether an issue may come from an item: some cannot be told apart. */
const isSource =
  (issue: Issue) =>
  ({ type, requirement }: PipeItem): boolean =>
    type === issue.type && requirement === issue.requirement;

/** Where in a pipe the check of an issue is; -1: elsewhere. */
export function stageOf(
  pipe: readonly PipeItem[],
  issue: Issue | undefined,
): number {
  return issue === undefined ? -1 : pipe.findIndex(isSource(issue));
}

/** How the value of a node was drawn, for it to be drawn again. */
export interface Drawn {
  readonly plan: Plan;
  readonly key: Key;
  readonly mode: number;
}

/** How a value was drawn. */
export interface Trace {
  /** By path. A refused draw, or another option, may have left some. */
  drawn: Map<string, Drawn>;
  /** The entries that an object was drawn without. */
  omitted: Map<object, Set<string>>;
}

export const createTrace = (): Trace => ({
  drawn: new Map(),
  omitted: new Map(),
});

export function omit({ omitted }: Trace, holder: object, name: string): void {
  const names = omitted.get(holder);
  if (names === undefined) omitted.set(holder, new Set([name]));
  else names.add(name);
}

/** Stands for every index of an array, or every key of an object. */
export const EVERY = "*";

type Keys = readonly string[];

/**
 * The keys that a check reads before it refuses a value, and those of the
 * issue. A check of `a || b` read both when it fails.
 */
export function watch(
  pipe: readonly PipeItem[],
  issue: Issue | undefined,
  value: unknown,
): Keys[] {
  if (issue === undefined) return [];
  const reads = new Map<string, Keys>();
  const add = (keys: Keys) => reads.set(keys.join("."), keys);
  const spy = (target: unknown, keys: Keys): unknown => {
    if (!isHolder(target)) return target;
    const isList = Array.isArray(target);
    const read = (name: string | symbol): Keys => {
      if (typeof name === "symbol") return keys;
      const below = [...keys, isList && INDEX.test(name) ? EVERY : name];
      add(below);
      return below;
    };
    return new Proxy(target, {
      get: (_, name) => spy(Reflect.get(target, name), read(name)),
      has: (_, name) => {
        read(name);
        return Reflect.has(target, name);
      },
      ownKeys: () => {
        add([...keys, EVERY]);
        return Reflect.ownKeys(target);
      },
    });
  };
  // The value as the check sees it, after the transformations before it.
  const seen = issue.path ? issue.path[0]?.input : issue.input;
  for (const item of pipe.filter(isSource(issue))) {
    try {
      const run = item["~run"] as (dataset: unknown, config: unknown) => void;
      run.call(item, { typed: true, value: spy(seen ?? value, []) }, {});
    } catch {
      // The user's code: what it read until then is known.
    }
  }
  if (issue.path) add(keysOf(issue));
  return [...reads.values()];
}

const keysOf = ({ path = [] }: Issue): Keys =>
  path.map(({ key }) => String(key));

const INDEX = /^\d+$/;

/** What an edit goes through: arrays and plain objects. */
export function isHolder(value: unknown): value is object {
  return Array.isArray(value) || isPlainObject(value);
}

/** A place in the value that a check depends on. */
export interface Field {
  holder: Record<string, unknown>;
  name: string;
  path: string;
  /** The path of the holder. */
  within: string;
  /** The path without the indexes: the same for every item of an array. */
  pattern: string;
  /** Not set below what a hook supplied. */
  drawn: Drawn | undefined;
}

export interface List {
  items: unknown[];
  path: string;
}

/** What a check links. */
export interface Links {
  /** In the order the check reads them. */
  fields: Field[];
  /** Those that may change. */
  free: Field[];
  /**
   * The same, by preference. The one that follows from the others is the one
   * the issue names, or else the last or the first the check reads.
   */
  targets: Field[];
  /** The arrays gone through. */
  lists: List[];
  isFixed: (path: string) => boolean;
  /** What may change and follows from a field: see coherence.ts. */
  followersOf: (field: Field) => Field[];
}

export function createLinks(
  { path, supplied }: State,
  { drawn, omitted }: Trace,
  value: object,
  issue: Issue,
  reads: readonly Keys[],
): Links {
  const lists = new Map<unknown[], string>();
  /** The keys of a holder, those left out included. */
  const namesIn = (holder: object): string[] => [
    ...Object.keys(holder),
    ...[...(omitted.get(holder) ?? [])].filter(
      (name) => !Object.hasOwn(holder, name),
    ),
  ];
  const fieldOf = (parent: Holder, name: string): Field => {
    const { holder, path: within } = parent;
    const path = below(within) + name;
    const step = Array.isArray(holder) ? EVERY : name;
    const pattern = `${parent.pattern}.${step}`;
    return { holder, name, path, within, pattern, drawn: drawn.get(path) };
  };
  /** The deepest fields on the way of the keys. */
  const follow = (parent: Holder, [name, ...rest]: Keys): Field[] => {
    if (name === undefined) return [];
    const { holder } = parent;
    if (Array.isArray(holder)) lists.set(holder, parent.path);
    const known = namesIn(holder);
    // The others are methods, the length of an array, keys of other options.
    const names = name === EVERY ? known : known.includes(name) ? [name] : [];
    return names.flatMap((one) => {
      const field = fieldOf(parent, one);
      const next = holder[one];
      const deeper = isHolder(next)
        ? follow({ ...field, holder: next as Field["holder"] }, rest)
        : [];
      return deeper.length > 0 ? deeper : [field];
    });
  };
  const root = { holder: value as Field["holder"], path, pattern: "" };
  const named = new Set(follow(root, keysOf(issue)).map(({ path }) => path));
  let found = reads.flatMap((keys) => follow(root, keys));
  // Keys that the input does not have: a transformation renamed them.
  if (found.length === 0) found = follow(root, [EVERY]);
  const places = new Map(found.map((field) => [field.path, field]));
  const holders = new Set([...places.keys()].flatMap(above));
  const fields = [...places.values()].filter(({ path }) => !holders.has(path));
  const fixed = new Set(
    [...(supplied ?? [])].flatMap((one) => [one, ...above(one)]),
  );
  const isFixed = (one: string) =>
    fixed.has(one) || above(one).some((holder) => supplied?.has(holder));
  const free = fields.filter(({ path, drawn }) => drawn && !isFixed(path));
  const isNamed = ({ path }: Field) => named.has(path);
  const others = free.filter((field) => !isNamed(field));
  return {
    fields,
    free,
    targets: [
      ...free.filter(isNamed),
      ...others.slice(-1),
      ...others.slice(0, -1),
    ],
    lists: [...lists].map(([items, path]) => ({ items, path })),
    isFixed,
    followersOf: (field) => {
      if (Array.isArray(field.holder)) return [];
      const parent = { holder: field.holder, path: field.within, pattern: "" };
      return namesIn(field.holder)
        .map((name) => fieldOf(parent, name))
        .filter(
          ({ path, drawn }) =>
            drawn?.key.sources.includes(field.name) && !isFixed(path),
        );
    },
  };
}

type Holder = Pick<Field, "holder" | "path" | "pattern">;

const below = (path: string) => (path === "" ? "" : `${path}.`);

/** The paths of what holds the node at `path`, the root as an empty one. */
export function above(path: string): string[] {
  const paths = path === "" ? [] : [""];
  for (let i = path.indexOf("."); i >= 0; i = path.indexOf(".", i + 1)) {
    paths.push(path.slice(0, i));
  }
  return paths;
}
