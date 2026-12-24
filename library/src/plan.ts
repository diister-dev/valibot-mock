/**
 * One plan per schema: how to draw an input of it, and whether the drawn
 * values have to be checked. A plan is made once, on first use, and kept as
 * long as its schema.
 *
 * Generation deals in INPUTS: what a node returns is a value its schema
 * accepts, before any transformation, and the output of the whole document is
 * computed by one parse at the root (see generator.ts).
 */
import { messageOf, MockGenerationError, shown } from "./errors.ts";
import { getFakeGenerator, getFakeHint } from "./fake.ts";
import type { LeafDefaults } from "./leaves.ts";
import { MAX_REPAIRS, patienceOf, repair } from "./repair.ts";
import {
  type AnySchema,
  isAltering,
  isScalar,
  isSchema,
  layoutOf,
  type PipeItem,
  unwrap,
} from "./schema.ts";
import { type Key, UNNAMED, unlinked } from "./semantics.ts";
import {
  ABSENT,
  defect,
  failure,
  recover,
  type State,
  succeed,
} from "./state.ts";
import { type FakeGeneratorFn, type ResolveNode, SKIP } from "./types.ts";
import {
  causeOf,
  type Check,
  createCheck,
  reasonOf,
  reasonsOf,
} from "./validate.ts";

/**
 * Draws an input of a node. `key` is that of the nearest enclosing object entry,
 * and `mode` the bits of state.ts.
 */
export type Draw = (state: State, key: Key, mode: number) => unknown;

export interface Plan {
  readonly schema: AnySchema;
  readonly compiler: Compiler;
  readonly draw: Draw;
  /** Every drawn value passes the whole schema. */
  readonly proven: boolean;
  /** Code of the user's transforms the value, and may throw on it. */
  readonly transforms: boolean;
  /** Made on first use: a proven plan rarely needs it. */
  check: Check | undefined;
  /** The generator attached with `fake()`. */
  readonly fake: FakeGeneratorFn<unknown> | null;
  /** One attached to a schema that sees a transformed value: worth a try. */
  readonly hint: FakeGeneratorFn<unknown> | null;
}

export interface Compiled {
  draw: Draw;
  proven: boolean;
}

/** What compiling a node needs from the rest. */
export interface Compiler {
  readonly defaults: Defaults;
  /** Scalar types without any pipe, already compiled. */
  readonly bare: Map<string, Compiled>;
  /**
   * The plan of a schema. Throws when there is no schema to draw from. That
   * of a child is only asked for to draw it: a recursive schema has no bottom.
   */
  readonly plan: (schema: AnySchema, state: State) => Plan;
}

/** The options a plan depends on. */
export interface Defaults extends LeafDefaults {
  defaultArrayMaxLength: number;
  /** The same for sets, maps and records. */
  defaultCollectionMaxSize: number;
}

/**
 * Makes the way to draw from a type of schema: `schema` as it is used, `head`
 * and `items` as laid out.
 */
export type Compile = (
  head: AnySchema,
  items: readonly PipeItem[],
  compiler: Compiler,
  schema: AnySchema,
) => Compiled;

export function createPlan(
  schema: AnySchema,
  compile: Compile,
  compiler: Compiler,
): Plan {
  const { head, items } = layoutOf(schema);
  const { draw, proven } = compile(head, items, compiler, schema);
  return {
    schema,
    compiler,
    draw,
    proven,
    transforms: items.some(isAltering),
    check: undefined,
    fake: getFakeGenerator(schema),
    hint: getFakeHint(schema),
  };
}

/** Whether the schema of a plan accepts a value: see {@link Check}. */
export function isValid(
  plan: Plan,
  state: State,
  value: unknown,
  last = false,
): boolean {
  plan.check ??= createCheck(plan.schema);
  return plan.check(state, value, last);
}

export function assertUsable(schema: AnySchema, state: State): void {
  if (!isSchema(schema)) {
    throw defect(
      failure(state, "missing", `expected a schema, received ${typeof schema}`),
    );
  }
  if (schema.async) {
    throw defect(
      failure(
        state,
        schema.type,
        "async schemas are not supported, use the sync version of the schema",
      ),
    );
  }
}

/** How the value of a node was drawn, for it to be drawn again. */
export interface Drawn {
  readonly plan: Plan;
  readonly key: Key;
  readonly mode: number;
}

/** The value of one node: the hooks' when they supply one, or a drawn one. */
export function run(plan: Plan, state: State, key: Key, mode: number): unknown {
  let value: unknown = SKIP;
  if (
    state.options.resolve !== null ||
    plan.fake !== null ||
    plan.hint !== null
  ) {
    value = askHooks(plan, state);
  }
  if (value === SKIP) {
    value =
      plan.proven && !(plan.transforms && state.memory.distrust)
        ? plan.draw(state, key, mode)
        : drawChecked(plan, state, key, mode);
  }
  // What a wrapper holds is at the same path, and comes before it.
  state.trace?.set(state.path, { plan, key, mode });
  return value;
}

/**
 * Refused draws allowed below one outermost checked node. Checked nodes
 * nested in one another multiply their attempts: this bounds the product.
 */
export const MAX_REFUSALS = 500_000;

/**
 * Refusals of a value that holds others after which its own checks are not
 * the only suspects: see `distrust` in state.ts.
 */
const MAX_TRUSTED = 3;

function drawChecked(
  plan: Plan,
  state: State,
  key: Key,
  mode: number,
): unknown {
  const { maxAttempts } = state.options;
  const { refused } = state.memory;
  const again = unlinked(key);
  const patience = patienceOf(plan, state);
  const { trace } = state;
  if (state.nesting++ === 0) state.refusals = 0;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt === MAX_TRUSTED && !isScalar(layoutOf(plan.schema).head)) {
      state.memory.distrust = true;
    }
    const isRepaired = attempt >= patience && attempt < patience + MAX_REPAIRS;
    if (isRepaired) state.trace ??= new Map();
    // What the draw throws is not retried: the node below did already.
    const under = attempt === 0 ? key : again;
    const value = plan.draw(
      state,
      attempt < maxAttempts / 2 ? under : UNNAMED,
      mode,
    );
    // An entry left out is not parsed by its object either.
    let isAccepted = value === ABSENT || isValid(plan, state, value);
    if (isAccepted) {
      if (refused.size > 0) refused.delete(plan);
    } else {
      refused.set(plan, (refused.get(plan) ?? 0) + 1);
      if (++state.refusals > MAX_REFUSALS) break;
      isAccepted = isRepaired && repair(plan, state, value, patience);
    }
    state.trace = trace;
    if (isAccepted) {
      state.nesting--;
      return value;
    }
  }
  throw exhausted(plan, state);
}

export function exhausted(plan: Plan, state: State): MockGenerationError {
  const { maxAttempts } = state.options;
  const reason = reasonOf(state.refusal);
  return new MockGenerationError(
    `Max attempts reached for schema type: ${plan.schema.type} at "${shown(state.path)}"` +
      ` (${maxAttempts} attempts)${reason ? `: ${reason}` : ""}` +
      " ; give the field a fake() or a resolve() hook",
    {
      path: state.path,
      schemaType: plan.schema.type,
      cause: causeOf(state.refusal),
    },
  );
}

/** Asks the caller, then the schema's author. {@link SKIP}: neither knows. */
function askHooks(plan: Plan, state: State): unknown {
  const { resolve } = state.options;
  if (resolve !== null) {
    const value = callResolve(plan, resolve, state);
    if (value !== SKIP) {
      if (isValid(plan, state, value)) return supplied(value, state);
      throw hookError(
        plan,
        state,
        `resolve() returned an invalid value at path "${shown(state.path)}"`,
        reasonsOf(state.refusal),
        causeOf(state.refusal),
      );
    }
  }
  const { fake, hint } = plan;
  if (fake !== null) return drawFake(plan, fake, state);
  if (hint !== null) {
    const value = callFake(plan, hint, state);
    if (isValid(plan, state, value)) return supplied(value, state);
  }
  return SKIP;
}

function drawFake(
  plan: Plan,
  fake: FakeGeneratorFn<unknown>,
  state: State,
): unknown {
  const { maxAttempts } = state.options;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const value = callFake(plan, fake, state);
    if (isValid(plan, state, value)) return supplied(value, state);
  }
  throw hookError(
    plan,
    state,
    `fake() returned no valid value in ${maxAttempts} attempts at path "${shown(state.path)}"`,
    reasonOf(state.refusal),
    causeOf(state.refusal),
  );
}

function callResolve(
  plan: Plan,
  resolve: (node: ResolveNode) => unknown,
  state: State,
): unknown {
  const { path, faker } = state;
  try {
    return resolve({ schema: unwrap(plan.schema), path, faker });
  } catch (error) {
    throw hookThrew(plan, state, "resolve()", error);
  }
}

function callFake(
  plan: Plan,
  fake: FakeGeneratorFn<unknown>,
  state: State,
): unknown {
  try {
    return fake(state.faker, { path: state.path });
  } catch (error) {
    throw hookThrew(plan, state, "fake()", error);
  }
}

function hookThrew(
  plan: Plan,
  state: State,
  hook: string,
  error: unknown,
): MockGenerationError {
  const what = `${hook} threw at path "${shown(state.path)}"`;
  return hookError(plan, state, what, messageOf(error), error);
}

/** The caller's code is at fault: no other branch may hide it. */
function hookError(
  plan: Plan,
  state: State,
  what: string,
  why: string,
  cause: unknown,
): MockGenerationError {
  const schemaType: string = plan.schema.type;
  return defect(
    new MockGenerationError(`${what} (schema type "${schemaType}"): ${why}`, {
      path: state.path,
      schemaType,
      cause,
    }),
  );
}

function supplied(value: unknown, state: State): unknown {
  if (typeof value === "object" && value !== null) state.foreign = true;
  // Where a value may be refused, and repaired: not this part of it.
  if (state.nesting > 0) (state.supplied ??= new Set()).add(state.path);
  return value;
}

/** What {@link attempt} returns when the branch has no value. */
export const FAILED = Symbol("failed");

/**
 * Draws from a branch that has an alternative. Its failure is an answer, not
 * an error, unless it comes from a mistake that must not go unnoticed.
 */
export function attempt(
  plan: Plan,
  state: State,
  key: Key,
  mode: number,
): unknown {
  const { path, depth, nesting } = state;
  try {
    const value = run(plan, state, key, mode);
    succeed(state, plan);
    return value;
  } catch (error) {
    recover(error, state, plan, { path, depth, nesting });
    return FAILED;
  }
}
