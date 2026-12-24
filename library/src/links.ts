/**
 * What a check on a whole object or array depends on. It is an opaque
 * function, but it can be watched: the fields it reads are the ones that
 * decide of its answer.
 */
import { shapeOf } from "./coherence.ts";
import {
  type AnySchema,
  CHOICES,
  isSchema,
  layoutOf,
  lazyTarget,
  NARROWING,
  type PipeItem,
  WIDENING,
} from "./schema.ts";
import { type Key, UNNAMED, unlinked } from "./semantics.ts";
import { isPlainObject, type State } from "./state.ts";
import { accepts } from "./validate.ts";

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
  schema: AnySchema;
  path: string;
  /** The path of the holder. */
  within: string;
  /** The path without the indexes: the same for every item of an array. */
  pattern: string;
  /** What it is drawn with: see plan.ts. */
  key: Key;
  mode: number;
  /** The fields of the holder that follow from it. */
  followers: () => Field[];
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
  /** Those of them that the issue names. */
  named: Field[];
  /**
   * All of them, by preference. The one that follows from the others is the
   * one the issue names, or else the last or the first the check reads.
   */
  targets: Field[];
  lists: List[];
  isFixed: (path: string) => boolean;
}

export function createLinks(
  schema: AnySchema,
  state: State,
  key: Key,
  value: object,
  issue: Issue,
  reads: readonly Keys[],
): Links {
  const { path } = state;
  const found = new Map<string, Field>();
  const lists = new Map<unknown[], string>();
  const root = { path, pattern: "", key };
  const look = (keys: Keys) => {
    const fields = fieldsAt(schema, value, keys, root, lists, state);
    for (const field of fields) found.set(field.path, field);
    return fields.map((field) => field.path);
  };
  for (const keys of reads) look(keys);
  const names = new Set(look(keysOf(issue)));
  // Keys that the input does not have: a transformation renamed them.
  if (found.size === 0) look([EVERY]);
  const holders = new Set([...found.keys()].flatMap(above));
  const fields = [...found.values()].filter(({ path }) => !holders.has(path));
  const supplied = state.supplied ?? NONE;
  const holding = new Set([...supplied].flatMap(above));
  const isFixed = (one: string) =>
    supplied.has(one) ||
    holding.has(one) ||
    above(one).some((holder) => supplied.has(holder));
  const free = fields.filter((field) => !isFixed(field.path));
  const named = free.filter((field) => names.has(field.path));
  const others = free.filter((field) => !names.has(field.path));
  return {
    fields,
    free,
    named,
    targets: [...named, ...others.slice(-1), ...others.slice(0, -1)],
    lists: [...lists].map(([items, path]) => ({ items, path })),
    isFixed,
  };
}

const NONE: ReadonlySet<string> = new Set();

/** The paths of what holds the node at `path`, the root as an empty one. */
function above(path: string): string[] {
  const paths = path === "" ? [] : [""];
  for (let i = path.indexOf("."); i >= 0; i = path.indexOf(".", i + 1)) {
    paths.push(path.slice(0, i));
  }
  return paths;
}

/** The deepest fields on the way of `keys`. Notes the arrays gone through. */
function fieldsAt(
  schema: AnySchema,
  value: object,
  [name, ...rest]: Keys,
  parent: Pick<Field, "path" | "pattern" | "key">,
  lists: Map<unknown[], string>,
  state: State,
): Field[] {
  if (name === undefined) return [];
  if (Array.isArray(value)) lists.set(value, parent.path);
  const holder = value as Field["holder"];
  return headsOf(schema, value).flatMap((head) => {
    const { names, modes, keysUnder, relations } = shapeOf(head);
    const keys = keysUnder(parent.key, state.options.semantics);
    const linked = parent.key === UNNAMED ? null : relations;
    const wanted =
      name !== EVERY ? [name] : [...new Set([...names, ...Object.keys(value)])];
    const fieldOf = (one: string, child: AnySchema): Field => {
      const index = names.indexOf(one);
      const own = keys[index];
      return {
        holder,
        name: one,
        schema: child,
        path: parent.path === "" ? one : `${parent.path}.${one}`,
        within: parent.path,
        pattern: `${parent.pattern}.${Array.isArray(value) ? EVERY : one}`,
        // What it follows from is read when it is drawn: it may change.
        key:
          own === undefined
            ? unlinked(parent.key)
            : (linked?.link(index, own, holder) ?? own),
        mode: modes[index] ?? 0,
        followers: () =>
          (linked?.followersOf(one) ?? []).map((name) =>
            fieldOf(name, head.entries[name]),
          ),
      };
    };
    return wanted.flatMap((one) => {
      const child = childOf(head, one, value);
      if (child === undefined) return [];
      const field = fieldOf(one, child);
      const next = holder[one];
      const deeper = isHolder(next)
        ? fieldsAt(child, next, rest, field, lists, state)
        : [];
      return deeper.length > 0 ? deeper : [field];
    });
  });
}

/** The schemas of structures that `value` was drawn from. */
function headsOf(schema: AnySchema, value: object): AnySchema[] {
  const { head } = layoutOf(schema);
  const { type } = head;
  if (WIDENING.has(type) || NARROWING.has(type)) {
    return headsOf(head.wrapped, value);
  }
  if (type === "lazy") {
    const target = lazyTarget(head);
    return target === undefined ? [] : headsOf(target, value);
  }
  if (type === "intersect") {
    return head.options.flatMap((one: AnySchema) => headsOf(one, value));
  }
  if (CHOICES.has(type)) {
    const option = head.options.find((one: AnySchema) => accepts(one, value));
    return option === undefined ? [] : headsOf(option, value);
  }
  return [head];
}

function childOf(head: AnySchema, name: string, value: object): AnySchema {
  if (Array.isArray(value)) {
    if (!INDEX.test(name) || Number(name) >= value.length) return undefined;
    return head.item ?? head.items?.[name] ?? head.rest;
  }
  const entry = head.entries?.[name];
  if (isSchema(entry)) return entry;
  // A method, not a key: `Object.prototype` is no entry.
  return name in Object.prototype ? undefined : (head.value ?? head.rest);
}
