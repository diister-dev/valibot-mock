/** Schemas that stand for others: wrappers, unions, variants, lazy ones. */
import * as v from "valibot";
import { areDisjoint } from "./disjoint.ts";
import { isIdentity } from "./identity.ts";
import {
  attempt,
  type Compile,
  type Compiled,
  type Compiler,
  FAILED,
  type Plan,
  run,
} from "./plan.ts";
import { pickOne } from "./random.ts";
import {
  canBeMissing,
  emptyValuesOf,
  heightOf,
  isRecursive,
  refusalOf,
} from "./recursion.ts";
import {
  type AnySchema,
  isSchema,
  isUnchecked,
  lazyTarget,
  type PipeItem,
} from "./schema.ts";
import type { Key } from "./semantics.ts";
import {
  ABSENT,
  deepen,
  endless,
  failure,
  isPassedOver,
  isTight,
  located,
  MAY_OMIT,
  NO_EMPTY,
  refusedBy,
  type State,
} from "./state.ts";

function lazily<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

/** How often a wrapper is empty when it may be. */
const EMPTY_SHARE: Record<string, number> = {
  nullable: 0.2,
  nullish: 2 / 3,
};

/** The same as the caller wants it, until too many values are refused. */
function shareOf(type: string, { options, effort }: State): number {
  const { optionalProbability, maxAttempts } = options;
  return optionalProbability === null ||
    type === "nullable" ||
    effort >= maxAttempts / 2
    ? (EMPTY_SHARE[type] ?? 0.5)
    : 1 - optionalProbability;
}

/** `optional`, `undefinedable`, `nullable`, `nullish`, `exact_optional`. */
export const compileWidening: Compile = (head, items, compiler, schema) => {
  const { type } = head;
  let wrapped: Plan | undefined;
  const usable = lazily(() => emptyValuesOf(schema));
  const omissible = lazily(() => canBeMissing(schema));
  const recursive = lazily(() => heightOf(head.wrapped) > 0);
  return {
    proven: isUnchecked(items),
    draw: (state, key, mode) => {
      const empty = drawEmpty(state, mode, usable(), omissible);
      const inner = mode & ~MAY_OMIT;
      const plan = (wrapped ??= compiler.plan(head.wrapped, state));
      if (empty === NONE) return run(plan, state, key, inner);
      if (
        (isTight(state) && recursive()) ||
        state.random() < shareOf(type, state)
      ) {
        return empty;
      }
      if (isPassedOver(state, plan)) return empty;
      const value = attempt(plan, state, key, inner);
      return value === FAILED ? empty : value;
    },
  };
};

/** No empty value is allowed. */
const NONE = Symbol("none");

/** The empty value to use if the node is to be empty. */
function drawEmpty(
  state: State,
  mode: number,
  values: readonly (null | undefined)[],
  omissible: () => boolean,
): unknown {
  const allowed: readonly unknown[] =
    (mode & NO_EMPTY) === 0
      ? values
      : values.filter((value) => !refusedBy(mode, value));
  let value = allowed.length === 0 ? NONE : allowed[0];
  if (allowed.length > 1) value = pickOne(state.random, allowed);
  // An object entry is left out rather than set to `undefined`.
  return (mode & MAY_OMIT) !== 0 &&
    (value === undefined || value === NONE) &&
    omissible()
    ? ABSENT
    : value;
}

/**
 * `non_optional`, `non_nullable`, `non_nullish`. The refusal is handed down to
 * the wrapped schema, which avoids most empty values by itself.
 */
export const compileNarrowing: Compile = (head, items, compiler) => {
  let wrapped: Plan | undefined;
  const refusal = refusalOf(head.type);
  return {
    // A default or a transformation may turn a value into an empty one.
    proven: isUnchecked(items) && isIdentity(head.wrapped),
    draw: (state, key, mode) => {
      const plan = (wrapped ??= compiler.plan(head.wrapped, state));
      const inner = (mode | refusal) & ~MAY_OMIT;
      // The one that refused it already repeats the draw.
      if ((mode & refusal) === refusal) return run(plan, state, key, inner);
      const { maxAttempts } = state.options;
      for (let i = 0; i < maxAttempts; i++) {
        const value = run(plan, state, key, inner);
        if (!refusedBy(refusal, value)) return value;
      }
      throw failure(
        state,
        head.type,
        `only empty values were drawn in ${maxAttempts} attempts`,
      );
    },
  };
};

/**
 * The options to draw from, without those that can only be empty where that is
 * refused and, within a deep recursion, those that do not end soonest.
 */
export function eligibleOptions(
  options: readonly AnySchema[],
  state: State,
  mode: number,
): readonly AnySchema[] {
  const isEnding = isTight(state);
  if (!isEnding && (mode & NO_EMPTY) === 0) return options;
  const heights = options.map((option) => heightOf(option, mode));
  const most = isEnding ? Math.min(...heights) : Number.MAX_VALUE;
  return options.filter((_, index) => heights[index]! <= most);
}

export const compileChoice: Compile = (head, items, compiler) => {
  const options = head.options as readonly AnySchema[];
  const plans = new Map<AnySchema, Plan>();
  const planOf = (option: AnySchema, state: State) => {
    let plan = plans.get(option);
    if (plan === undefined) {
      plan = compiler.plan(option, state);
      plans.set(option, plan);
    }
    return plan;
  };
  return {
    // A variant only parses with the first option its discriminator tells.
    proven:
      isUnchecked(items) && (head.type === "union" || areDisjoint(options)),
    draw: (state, key, mode) => {
      const inner = mode & ~MAY_OMIT;
      let left = eligibleOptions(options, state, inner);
      if (state.memory.failed.size > 0) {
        const promising = left.filter(
          (option) => !isPassedOver(state, planOf(option, state)),
        );
        if (promising.length > 0) left = promising;
      }
      let cause: unknown;
      while (left.length > 0) {
        const option = pickOne(state.random, left);
        const value = attempt(planOf(option, state), state, key, inner);
        if (value !== FAILED) return value;
        cause = state.lastFailure;
        left = left.filter((other) => other !== option);
      }
      throw failure(
        state,
        head.type,
        options.length === 0
          ? "it has no option"
          : `none of its ${options.length} options could be drawn`,
        cause,
      );
    },
  };
};

export const compileLazy: Compile = (head, items, compiler) => {
  if (head.getter.length > 0) return compileReading(head, items, compiler);
  let known: { plan: Plan; recursive: boolean } | undefined;
  const look = (state: State) => {
    const target = lazyTarget(head);
    // Throws, so that nothing is kept, when the getter is not ready.
    const plan = compiler.plan(target, state);
    return { plan, recursive: isRecursive(head, target) };
  };
  return {
    proven: isUnchecked(items),
    draw: (state, key, mode) => {
      const { plan, recursive } = (known ??= locate(state, () => look(state)));
      const inner = mode & ~MAY_OMIT;
      if (!recursive) return run(plan, state, key, inner);
      return enter(plan, state, key, inner, heightOf(head, inner));
    },
  };
};

function enter(
  plan: Plan,
  state: State,
  key: Key,
  mode: number,
  height: number,
): unknown {
  if (height === Number.POSITIVE_INFINITY) throw endless(state);
  deepen(state, 1);
  const value = run(plan, state, key, mode);
  state.depth--;
  return value;
}

/** The getter is the user's code, and may not be ready yet. */
function locate<T>(state: State, get: () => T): T {
  try {
    return get();
  } catch (error) {
    throw located(error, state, "lazy");
  }
}

/**
 * A getter that reads the value to parse. There is none yet: it is asked with
 * an empty object, then with the values drawn from its answers, until one of
 * them is accepted.
 */
function compileReading(
  head: AnySchema,
  items: readonly PipeItem[],
  compiler: Compiler,
): Compiled {
  return {
    proven: isUnchecked(items),
    draw: (state, key, mode) => {
      const { maxAttempts } = state.options;
      let value: unknown = {};
      for (let i = 0; i < maxAttempts; i++) {
        const schema = locate(state, () => head.getter(value));
        if (!isSchema(schema)) break;
        const plan = compiler.plan(schema, state);
        value = enter(plan, state, key, mode & ~MAY_OMIT, 0);
        if (v.safeParse(head, value).success) return value;
      }
      throw failure(
        state,
        "lazy",
        "its getter reads the value to parse, and accepts none that was drawn",
      );
    },
  };
}
