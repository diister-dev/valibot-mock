/** What one `generate()` call carries through the tree of schemas. */
import type { Faker } from "@faker-js/faker";
import { cannotGenerate, messageOf, MockGenerationError } from "./errors.ts";
import type { ResolvedOptions } from "./options.ts";
import { randomOf } from "./random.ts";
import type { Refused } from "./repair.ts";
import type { Key, Meaning } from "./semantics.ts";
import type { Refusal } from "./validate.ts";

/** An object entry left out, as opposed to one set to `undefined`. */
export const ABSENT = Symbol("absent");

/** Bits of the mode a node is drawn in. */
export const NO_UNDEFINED = 1;
export const NO_NULL = 2;
export const NO_EMPTY = NO_UNDEFINED | NO_NULL;
/** The node is an object entry that may be left out. */
export const MAY_OMIT = 4;

export const EMPTY_VALUES = [null, undefined] as const;

/** Whether the mode refuses `value` as an empty one. */
export function refusedBy(mode: number, value: unknown): boolean {
  return (
    (value === undefined && (mode & NO_UNDEFINED) !== 0) ||
    (value === null && (mode & NO_NULL) !== 0)
  );
}

interface Failures {
  count: number;
  /** How often the branch is still to be passed over. */
  skips: number;
}

/** What a generator learns from one value to the next. */
export interface Memory {
  /** Branches that could not be drawn since they last were. */
  readonly failed: Map<object, Failures>;
  /**
   * A value whose nodes were all proven was refused as a whole: code of the
   * user's in a transformation may throw or report issues. Every node that has
   * some is then parsed on its own.
   */
  distrust: boolean;
  /** By plan, those whose latest draw was refused. */
  readonly refused: Map<object, Refused>;
}

/** What a value has to be, for the first scalar drawn under a key. */
export interface Link {
  readonly key: Key;
  readonly meaning: Meaning;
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
  /** Branches given up since the start. */
  failures: number;
  /** A hook supplied an object: it may hold what a parse strips. */
  foreign: boolean;
  /** What the entry being drawn has to be given those next to it. */
  link: Link | null;
  /** Names are ignored: the values they suggest were refused so far. */
  unnamed: boolean;
  /** Paths of what hooks supplied within a value that is checked. */
  supplied: Set<string> | null;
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
    failures: 0,
    foreign: false,
    link: null,
    unnamed: false,
    supplied: null,
    parsedBy: null,
    parsedInput: undefined,
    parsedOutput: undefined,
    refusal: null,
    lastFailure: undefined,
  };
}

export function createMemory(): Memory {
  return { failed: new Map(), distrust: false, refused: new Map() };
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
  return cannotGenerate(reason, { path: state.path, schemaType, cause });
}

/** A mistake in the schema or in a hook, which no other branch must hide. */
export function defect(error: MockGenerationError): MockGenerationError {
  defects.add(error);
  return error;
}

/** Whether another branch may be drawn instead of the one that threw. */
function isRecoverable(error: unknown): boolean {
  return error instanceof MockGenerationError && !defects.has(error);
}

/** Failures in a row before a branch is passed over. */
const MAX_FAILURES = 5;
/** How much longer a branch is passed over after each more of them. */
const PATIENCE = 4;

/** Where to resume after a branch that threw. */
export interface Place {
  path: string;
  depth: number;
  nesting: number;
}

/**
 * Resumes at `place` after `branch`, which it can do without, threw. Throws
 * again what must not go unnoticed.
 */
export function recover(
  error: unknown,
  state: State,
  branch: object,
  { path, depth, nesting }: Place,
): void {
  if (!isRecoverable(error)) throw error;
  state.failures++;
  state.path = path;
  state.depth = depth;
  state.nesting = nesting;
  state.lastFailure = error;
  state.link = null;
  const { failed } = state.memory;
  const count = (failed.get(branch)?.count ?? 0) + 1;
  const skips = PATIENCE * Math.max(0, count - MAX_FAILURES + 1);
  failed.set(branch, { count, skips });
}

/** Forgets the failures of a branch that was drawn at last. */
export function succeed(state: State, branch: object): void {
  if (state.memory.failed.size > 0) state.memory.failed.delete(branch);
}

/**
 * Whether to do without a branch that keeps failing. It is given another
 * chance now and then, less and less often: it may only be hard to draw. A
 * `resolve` hook answers differently from one place to the next: with one,
 * nothing can be told in advance.
 */
export function isPassedOver(state: State, branch: object): boolean {
  if (state.memory.failed.size === 0 || state.options.resolve !== null) {
    return false;
  }
  const failures = state.memory.failed.get(branch);
  if (failures === undefined || failures.skips === 0) return false;
  failures.skips--;
  return true;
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

/**
 * Nested recursive schemas past which none is entered any more. Avoiding
 * recursion starts much sooner: only a schema that has no other way, for a
 * reason that was not foreseen, gets there.
 */
const MAX_DEPTH = 50;
/**
 * Branches given up in one `generate()` before schemas do without recursion.
 * Where most branches have no value, those left to try multiply from one level
 * to the next.
 */
const MAX_GIVEN_UP = 10_000;

/** Goes that many recursive lazy schemas deeper. */
export function deepen(state: State, levels: number): void {
  const { depth, failures } = state;
  if (depth >= MAX_DEPTH || (depth > 0 && failures > MAX_GIVEN_UP)) {
    throw endless(state);
  }
  state.depth += levels;
  state.expansions += levels;
}

export function endless(state: State): MockGenerationError {
  return failure(state, "lazy", "the recursive schema has no finite value");
}

export function isPlainObject(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Defines an own property whatever its name: `__proto__` is a setter. */
export function assign(target: object, name: string, value: unknown): void {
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
