/** Finds the plan of a schema, and makes it the first time. */
import {
  compileChoice,
  compileLazy,
  compileNarrowing,
  compileWidening,
} from "./choices.ts";
import {
  compileArray,
  compileMap,
  compileObject,
  compileRecord,
  compileSet,
  compileTuple,
} from "./containers.ts";
import type { MockGenerationError } from "./errors.ts";
import { compileIntersect } from "./intersect.ts";
import { roleOf } from "./leaf-pipe.ts";
import { compileLeaf } from "./leaves.ts";
import {
  assertUsable,
  type Compile,
  type Compiled,
  type Compiler,
  createPlan,
  type Defaults,
  type Plan,
  run,
} from "./plan.ts";
import {
  type AnySchema,
  factsOf,
  isInert,
  layoutOf,
  type PipeItem,
  PLAIN,
} from "./schema.ts";
import type { Meaning } from "./semantics.ts";
import {
  createMemory,
  createState,
  defect,
  failure,
  type State,
} from "./state.ts";

const COMPILERS = new Map<string, Compile>([
  ["object", compileObject],
  ["loose_object", compileObject],
  ["strict_object", compileObject],
  ["object_with_rest", compileObject],
  ["tuple", compileTuple],
  ["loose_tuple", compileTuple],
  ["strict_tuple", compileTuple],
  ["tuple_with_rest", compileTuple],
  ["array", compileArray],
  ["record", compileRecord],
  ["map", compileMap],
  ["set", compileSet],
  ["union", compileChoice],
  ["variant", compileChoice],
  ["intersect", compileIntersect],
  ["lazy", compileLazy],
  ["optional", compileWidening],
  ["exact_optional", compileWidening],
  ["undefinedable", compileWidening],
  ["nullable", compileWidening],
  ["nullish", compileWidening],
  ["non_optional", compileNarrowing],
  ["non_nullable", compileNarrowing],
  ["non_nullish", compileNarrowing],
]);

/** A schema without children, or one of a type nobody here knows. */
const compileScalar: Compile = (head, items, { defaults, bare }) => {
  const { type } = head;
  // The same for every schema of the type: `v.string()` is everywhere.
  if (items.length > 0 || !PLAIN.has(type)) {
    return createScalar(head, items, defaults);
  }
  let compiled = bare.get(type);
  if (compiled === undefined) {
    compiled = createScalar(head, items, defaults);
    bare.set(type, compiled);
  }
  return compiled;
};

/**
 * The pipe without the functions of the user's it ends with. They may do
 * anything, so nothing in their presence is proven; but they check nothing,
 * and the parse of the root tells if one of them throws.
 */
function telling(items: readonly PipeItem[]): readonly PipeItem[] {
  let end = items.length;
  while (end > 0 && tellsNothing(items[end - 1]!)) end--;
  return items.slice(0, end);
}

function tellsNothing(item: PipeItem): boolean {
  return (
    isInert(item) || (item.type === "transform" && roleOf(item) === "opaque")
  );
}

function createScalar(
  head: AnySchema,
  items: readonly PipeItem[],
  defaults: Defaults,
): Compiled {
  const { type } = head;
  const leaf = compileLeaf(head, telling(items), defaults);
  if (leaf === null) {
    return {
      proven: true,
      draw: (state) => {
        throw defect(
          failure(
            state,
            type,
            "this type is not supported, give it a fake() or a resolve() hook",
          ),
        );
      },
    };
  }
  return {
    proven: leaf.proven,
    draw: (state, key) => {
      const { semantics } = state.options;
      let meaning: Meaning | null = null;
      let linked: Meaning | null = null;
      if (leaf.named && semantics !== null && !state.unnamed) {
        meaning = semantics.get(key);
        if (state.link !== null && state.link.key === key) {
          linked = state.link.meaning;
          // For one value: the items of an array would all be the same.
          state.link = null;
        }
      }
      try {
        return leaf.draw(state.faker, state.path, meaning, linked);
      } catch (error) {
        const failed = error as MockGenerationError;
        // Something broke: that is not the same as having no value.
        throw failed.cause === undefined ? failed : defect(failed);
      }
    },
  };
}

/** Plans kept per schema, for as many sets of options. */
const MAX_PLANS = 4;

function createCompiler(sizes: Omit<Defaults, "compileNested">): Compiler {
  const plan = (schema: AnySchema, state: State): Plan => {
    assertUsable(schema, state);
    // Most schemas are bare scalars, whose plan costs less than a record in a
    // weak map: the schema that holds them keeps it.
    if (!schema.pipe && PLAIN.has(schema.type)) {
      return createPlan(schema, compileScalar, compiler);
    }
    const plans = (factsOf(schema).plans ??= []);
    const known = plans.find((entry) => entry.compiler === compiler);
    if (known !== undefined) return known.plan;
    const { type } = layoutOf(schema).head;
    const created = createPlan(
      schema,
      COMPILERS.get(type) ?? compileScalar,
      compiler,
    );
    if (plans.length >= MAX_PLANS) plans.shift();
    plans.push({ compiler, plan: created });
    return created;
  };
  const compiler: Compiler = {
    defaults: {
      ...sizes,
      // A string parsed as JSON holds a value of a schema of its own.
      compileNested: (schema) => (faker, path) => {
        const state = createState(NESTED_OPTIONS, faker, createMemory());
        state.path = path;
        return run(plan(schema, state), state, "", 0);
      },
    },
    bare: new Map(),
    plan,
  };
  return compiler;
}

const NESTED_OPTIONS = {
  maxAttempts: 100,
  semantics: null,
  resolve: null,
} as const;

/**
 * One compiler per set of the options its plans depend on, so that generators
 * with the same options share the plans of a schema. Bounded: the options may
 * be anything.
 */
const compilers = new Map<string, Compiler>();
const MAX_COMPILERS = 16;

export function compilerFor(sizes: Omit<Defaults, "compileNested">): Compiler {
  const key = Object.values(sizes).join("/");
  let compiler = compilers.get(key);
  if (compiler === undefined) {
    compiler = createCompiler(sizes);
    if (compilers.size >= MAX_COMPILERS) {
      compilers.delete(compilers.keys().next().value as string);
    }
    compilers.set(key, compiler);
  }
  return compiler;
}
