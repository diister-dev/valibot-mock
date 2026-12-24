/** What one `generate()` call carries through the tree of schemas. */
import type { Faker } from "@faker-js/faker";
import { MockGenerationError } from "./errors.ts";
import type { ResolvedOptions } from "./options.ts";
import type { Plan } from "./plan.ts";
import { randomOf } from "./random.ts";
import { messageOf, type Refusal } from "./validate.ts";

/** An object entry left out, as opposed to one set to `undefined`. */
export const ABSENT = Symbol("absent");

/** Bits of the mode a node is drawn in. */
export const NO_UNDEFINED = 1;
export const NO_NULL = 2;
/** The node is an object entry that may be left out. */
export const MAY_OMIT = 4;

/** Whether the mode refuses `value` as an empty one. */
export function refusedBy(mode: number, value: unknown): boolean {
  return (
    (value === undefined && (mode & NO_UNDEFINED) !== 0) ||
    (value === null && (mode & NO_NULL) !== 0)
  );
}

/** What a generator learns from one value to the next. */
export interface Memory {
  /** Branches that could not be drawn, and how many times. */
  readonly failed: Map<Plan, number>;
  /**
   * A value whose nodes were all proven was refused as a whole: code of the
   * user's in a transformation throws or reports issues. Every node that has
   * some is then parsed on its own.
   */
  distrust: boolean;
}

export interface State {
  readonly faker: Faker;
  readonly random: () => number;
  readonly options: ResolvedOptions;
  readonly memory: Memory;
  /**
   * Dot-separated location of the node being drawn. It is not restored when
   * an error goes through, so that the error can be located.
   */
  path: string;
  /** Recursive lazy schemas around the node. */
  depth: number;
  /** Recursive lazy schemas entered since the start. */
  expansions: number;
  /** Nodes around this one whose draws are checked, and may be repeated. */
  nesting: number;
  /** Refused draws since the outermost checked node began. */
  refusals: number;
  /** A hook supplied an object: it may hold what a parse strips. */
  foreign: boolean;
  /** The last value a node accepted by parsing it, and what came out. */
  parsedBy: object | null;
  parsedInput: unknown;
  parsedOutput: unknown;
  /** Why the last refused value was. */
  refusal: Refusal;
  /** Why the last branch that was given up had no value. */
  lastFailure: unknown;
}

export function createState(
  options: ResolvedOptions,
  faker: Faker,
  memory: Memory,
): State {
  return {
    faker,
    random: randomOf(faker),
    options,
    memory,
    path: "",
    depth: 0,
    expansions: 0,
    nesting: 0,
    refusals: 0,
    foreign: false,
    parsedBy: null,
    parsedInput: undefined,
    parsedOutput: undefined,
    refusal: null,
    lastFailure: undefined,
  };
}

export function createMemory(): Memory {
  return { failed: new Map(), distrust: false };
}

/** Errors that say something is wrong, not that a branch has no value. */
const defects = new WeakSet<Error>();

/** The schema has no value here; another branch may have one. */
export function failure(
  state: State,
  schemaType: string,
  reason: string,
  cause?: unknown,
): MockGenerationError {
  return new MockGenerationError(
    `Cannot generate a value at "${state.path}" (schema type "${schemaType}"): ${reason}`,
    { path: state.path, schemaType, cause },
  );
}

/** A mistake in the schema or in a hook, which no other branch must hide. */
export function defect(error: MockGenerationError): MockGenerationError {
  defects.add(error);
  return error;
}

/** Whether another branch may be drawn instead of the one that threw. */
export function isRecoverable(error: unknown): boolean {
  return error instanceof MockGenerationError && !defects.has(error);
}

/** The error to show for anything thrown while drawing the current node. */
export function located(
  error: unknown,
  state: State,
  schemaType: string,
): MockGenerationError {
  if (error instanceof MockGenerationError) return error;
  // Both engines report an exhausted stack with a RangeError of this text.
  if (error instanceof RangeError && /call stack/i.test(error.message)) {
    return defect(
      failure(state, schemaType, "the schema nests too deeply", error),
    );
  }
  return defect(failure(state, schemaType, messageOf(error), error));
}

/** Nested recursive schemas past which values get as small as they can. */
const SHALLOW = 3;
/** The same for the total entered, whatever their nesting. */
const MAX_EXPANSIONS = 500;

/**
 * Whether what is recursive must now be avoided: the empty case, no item, the
 * option that ends soonest.
 */
export function isTight(state: State): boolean {
  return (
    state.depth > 0 &&
    (state.depth >= SHALLOW || state.expansions >= MAX_EXPANSIONS)
  );
}

export function isPlainObject(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
