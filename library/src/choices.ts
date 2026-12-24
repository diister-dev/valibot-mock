/** Schemas that stand for others: wrappers, unions, variants, lazy ones. */
import * as v from "valibot";
import { areDisjoint, isIdentity } from "./identity.ts";
import type { PipeItem } from "./leaves.ts";
import {
  attempt,
  type Compile,
  type Compiled,
  type Compiler,
  FAILED,
  isHopeless,
  type Plan,
  run,
} from "./plan.ts";
import {
  emptyValuesOf,
  heightOf,
  isRecursive,
  refusalOf,
} from "./recursion.ts";
import {
  type AnySchema,
  isAltering,
  isInert,
  isSchema,
  lazyTarget,
} from "./schema.ts";
import {
  ABSENT,
  failure,
  isTight,
  located,
  MAY_OMIT,
  NO_NULL,
  NO_UNDEFINED,
  refusedBy,
  type State,
} from "./state.ts";

/** Whether a pipe holds no check: what its head accepts passes it. */
function isUnchecked(items: readonly PipeItem[]): boolean {
  return items.every((item) => isInert(item) || isAltering(item));
}

function lazily<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

/** How often a wrapper is empty when it may be. */
const EMPTY_SHARE: Record<string, number> = {
  nullable: 0.2,
  nullish: 2 / 3,
};

/** `optional`, `undefinedable`, `nullable`, `nullish`, `exact_optional`. */
export const compileWidening: Compile = (head, items, compiler) => {
  const { type } = head;
  const wrapped = compiler.child(head.wrapped);
  const omittable = type !== "nullable" && type !== "undefinedable";
  // A default takes the place of the empty value, and has to be valid too.
  const usable = lazily(() =>
    emptyValuesOf(type).filter((value) => defaultSuits(head, () => value)),
  );
  const omissible = lazily(
    () => omittable && defaultSuits(head, () => v.getDefault(head)),
  );
  const recursive = lazily(() => heightOf(head.wrapped) > 0);
  const share = EMPTY_SHARE[type] ?? 0.5;
  return {
    proven: isUnchecked(items),
    draw: (state, key, mode) => {
      const empty = drawEmpty(state, mode, usable(), omissible);
      const inner = mode & ~MAY_OMIT;
      if (empty === NONE) return run(wrapped(state), state, key, inner);
      if ((isTight(state) && recursive()) || state.random() < share) {
        return empty;
      }
      const plan = wrapped(state);
      if (isHopeless(plan, state)) return empty;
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
  const allowed: unknown[] =
    (mode & (NO_NULL | NO_UNDEFINED)) === 0
      ? (values as unknown[])
      : values.filter((value) => !refusedBy(mode, value));
  const value =
    allowed.length > 1
      ? allowed[Math.floor(state.random() * allowed.length)]
      : allowed.length === 1
        ? allowed[0]
        : NONE;
  // An object entry is left out rather than set to `undefined`.
  return (mode & MAY_OMIT) !== 0 &&
    (value === undefined || value === NONE) &&
    omissible()
    ? ABSENT
    : value;
}

/** Whether an empty value is accepted, as a default has to be valid too. */
function defaultSuits(head: AnySchema, empty: () => unknown): boolean {
  if (head.default === undefined) return true;
  try {
    return v.safeParse(head, empty()).success;
  } catch {
    // The default is a function, or its schema runs one: the user's.
    return false;
  }
}

/**
 * `non_optional`, `non_nullable`, `non_nullish`. The refusal is handed down to
 * the wrapped schema, which avoids most empty values by itself.
 */
export const compileNarrowing: Compile = (head, items, compiler) => {
  const wrapped = compiler.child(head.wrapped);
  const refusal = refusalOf(head.type);
  return {
    // A default or a transformation may turn a value into an empty one.
    proven: isUnchecked(items) && isIdentity(head.wrapped),
    draw: (state, key, mode) => {
      const plan = wrapped(state);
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

/** Types that hold nothing but an empty value. */
const EMPTY_TYPES: Record<string, null | undefined> = {
  null: null,
  undefined: undefined,
  void: undefined,
};

function isRefused({ type }: AnySchema, mode: number): boolean {
  return type in EMPTY_TYPES && refusedBy(mode, EMPTY_TYPES[type]);
}

/**
 * The options to draw from, without those that can only be empty where that is
 * refused and, within a deep recursion, those that do not end soonest.
 */
export function eligibleOptions(
  options: readonly AnySchema[],
  state: State,
  mode: number,
): readonly AnySchema[] {
  let eligible = options;
  if ((mode & (NO_NULL | NO_UNDEFINED)) !== 0) {
    eligible = eligible.filter((option) => !isRefused(option, mode));
  }
  if (isTight(state)) {
    const heights = eligible.map((option) => heightOf(option, mode));
    const lowest = Math.min(...heights);
    eligible = eligible.filter((_, index) => heights[index] === lowest);
  }
  return eligible;
}

export const compileChoice: Compile = (head, items, compiler) => {
  const options = head.options as readonly AnySchema[];
  const plans = new Map(
    options.map((option) => [option, compiler.child(option)]),
  );
  const plan = (option: AnySchema, state: State) => plans.get(option)!(state);
  const first = options.map((option) => plans.get(option)!);
  return {
    proven:
      isUnchecked(items) && (head.type === "union" || isDiscriminated(head)),
    draw: (state, key, mode) => {
      const inner = mode & ~MAY_OMIT;
      const { failed } = state.memory;
      if (inner === 0 && failed.size === 0 && !isTight(state)) {
        const index = Math.floor(state.random() * first.length);
        if (index < first.length) {
          const value = attempt(first[index]!(state), state, key, inner);
          if (value !== FAILED) return value;
        }
      }
      let left = [...eligibleOptions(options, state, inner)];
      const promising = left.filter(
        (option) => !isHopeless(plan(option, state), state),
      );
      if (promising.length > 0) left = promising;
      while (left.length > 0) {
        const index = Math.floor(state.random() * left.length);
        const option = left[index]!;
        const value = attempt(plan(option, state), state, key, inner);
        if (value !== FAILED) return value;
        left = left.filter((other) => other !== option);
      }
      throw failure(
        state,
        head.type,
        options.length === 0
          ? "it has no option"
          : `none of its ${options.length} options could be drawn`,
        state.lastFailure,
      );
    },
  };
};

/**
 * Whether the discriminator of a variant tells its options apart: only then
 * is the option a value was drawn from sure to be the one that parses it.
 */
function isDiscriminated(variant: AnySchema): boolean {
  const options = variant.options as AnySchema[];
  return options.every((option, index) =>
    options
      .slice(0, index)
      .every((earlier) => areDisjoint(earlier, option, [variant.key])),
  );
}

/**
 * Nested recursive schemas past which none is entered any more. Avoiding
 * recursion starts much sooner: only a schema that has no other way, for a
 * reason that was not foreseen, gets there.
 */
const MAX_DEPTH = 100;

export const compileLazy: Compile = (head, items, compiler) => {
  if (head.getter.length > 0) return compileReading(head, items, compiler);
  const target = lazily(() => {
    const schema = lazyTarget(head);
    return {
      plan: compiler.child(schema),
      recursive: isRecursive(head),
      finite: Number.isFinite(heightOf(head)),
    };
  });
  return {
    proven: isUnchecked(items),
    draw: (state, key, mode) => {
      const { plan, recursive, finite } = locate(state, target);
      const inner = mode & ~MAY_OMIT;
      if (!recursive) return run(plan(state), state, key, inner);
      return enter(plan(state), state, key, inner, finite);
    },
  };
};

function enter(
  plan: Plan,
  state: State,
  key: string,
  mode: number,
  finite: boolean,
): unknown {
  if (!finite || state.depth >= MAX_DEPTH) {
    throw failure(state, "lazy", "the recursive schema has no finite value");
  }
  state.depth++;
  state.expansions++;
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
        value = enter(plan, state, key, mode & ~MAY_OMIT, true);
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
