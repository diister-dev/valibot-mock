/** Parses values, and keeps what the parse says about them. */
import * as v from "valibot";
import { messageOf } from "./errors.ts";
import { isIdentity, mayBeObject } from "./identity.ts";
import { type AnySchema, layoutOf, reaches } from "./schema.ts";
import { assign, type State } from "./state.ts";

/**
 * Whether the schema accepts a value. The output, or the refusal, is left in
 * the state. `last` tells that the value will not be parsed again.
 */
export type Check = (state: State, value: unknown, last?: boolean) => boolean;

/** Why a value was refused: valibot's issues, or what the parse threw. */
export type Refusal =
  | { issues: readonly v.BaseIssue<unknown>[] }
  | { error: unknown }
  | null;

export function createCheck(schema: AnySchema): Check {
  const parse = schema.fallback === undefined ? parseWith : behindFallback();
  let copies: boolean | undefined;
  return (state, value, last) => {
    if (typeof value !== "object" || value === null || last) {
      return parse(schema, state, value, value);
    }
    // A transformation may move the date it is given: the parse of the root
    // would then move it twice.
    copies ??= !isIdentity(schema) && mayHoldDates(schema);
    return parse(schema, state, value, copies ? copyDates(value) : value);
  };
}

function mayHoldDates(schema: AnySchema): boolean {
  const holds = (one: AnySchema) => mayBeObject(layoutOf(one).head);
  return holds(schema) || reaches(schema, holds);
}

/**
 * The same value with dates of its own, plain containers included. Instances
 * of other classes, those that extend `Date` too, are shared: nothing tells
 * how to copy them. `copies` holds those made: a hook's value may be cyclic.
 */
export function copyDates(
  value: unknown,
  copies = new Map<unknown, unknown>(),
): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (copies.has(value)) return copies.get(value);
  const keep = <T>(made: T): T => {
    copies.set(value, made);
    return made;
  };
  const copy = (one: unknown) => copyDates(one, copies);
  switch (Object.getPrototypeOf(value)) {
    case Date.prototype:
      return keep(new Date(value as Date));
    case Array.prototype: {
      const items = keep<unknown[]>([]);
      for (const item of value as unknown[]) items.push(copy(item));
      return items;
    }
    case Set.prototype: {
      const set = keep(new Set());
      for (const item of value as Set<unknown>) set.add(copy(item));
      return set;
    }
    case Map.prototype: {
      const map = keep(new Map());
      for (const [key, one] of value as Map<unknown, unknown>) {
        map.set(copy(key), copy(one));
      }
      return map;
    }
    case Object.prototype:
    case null: {
      const object = keep({});
      for (const [key, one] of Object.entries(value)) {
        assign(object, key, copy(one));
      }
      return object;
    }
    default:
      return value;
  }
}

/** Parses `input`, which stands for `value`. */
function parseWith(
  schema: AnySchema,
  state: State,
  value: unknown,
  input: unknown,
): boolean {
  let parsed: v.SafeParseResult<v.GenericSchema>;
  try {
    parsed = v.safeParse(schema, input);
  } catch (error) {
    // Code of the user's, in a check or a transformation. Another value may
    // suit it better.
    state.refusal = { error };
    return false;
  }
  if (!parsed.success) {
    state.refusal = { issues: parsed.issues };
    return false;
  }
  state.parsedBy = schema;
  state.parsedInput = value;
  state.parsedOutput = parsed.output;
  return true;
}

/** Whether a schema accepts a value, whatever it does with it. */
export function accepts(schema: AnySchema, value: unknown): boolean {
  try {
    return v.safeParse(schema, value).success;
  } catch {
    // The user's code, given a value it does not expect.
    return false;
  }
}

/**
 * A schema with a fallback accepts anything, by returning the fallback. The
 * parse is run with one that tells when it is used.
 */
function behindFallback(): typeof parseWith {
  let issues: v.BaseIssue<unknown>[] | undefined;
  let probe: AnySchema;
  return (schema, state, value, input) => {
    probe ??= Object.create(schema, {
      fallback: {
        value: (dataset: { issues: v.BaseIssue<unknown>[] }) => {
          issues = dataset.issues;
        },
      },
    });
    issues = undefined;
    if (!parseWith(probe, state, value, input)) return false;
    if (issues === undefined) return true;
    state.refusal = { issues };
    return false;
  };
}

/** The first reason of a refusal, truncated: a message may quote the value. */
export function reasonOf(refusal: Refusal): string {
  if (refusal === null) return "";
  if ("error" in refusal) {
    return `a check or a transformation threw: ${messageOf(refusal.error)}`;
  }
  const issue = refusal.issues[0]!;
  const where = v.getDotPath(issue);
  const text = `${where ? `${where}: ` : ""}${issue.message}`;
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** Every reason of a refusal. */
export function reasonsOf(refusal: Refusal): string {
  return refusal !== null && "issues" in refusal
    ? refusal.issues.map((issue) => issue.message).join("; ")
    : reasonOf(refusal);
}

export function causeOf(refusal: Refusal): unknown {
  return refusal !== null && "error" in refusal ? refusal.error : undefined;
}
