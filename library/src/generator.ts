import type * as v from "valibot";
import { compilerFor } from "./compile.ts";
import { MockGenerationError } from "./errors.ts";
import { isIdentity } from "./identity.ts";
import {
  createFaker,
  type ResolvedOptions,
  resolveOptions,
  resolveSizes,
} from "./options.ts";
import { exhausted, isValid, type Plan, run } from "./plan.ts";
import { NO_KEY, UNNAMED } from "./semantics.ts";
import {
  createMemory,
  isPlainObject,
  located,
  NO_NULL,
  NO_UNDEFINED,
  State,
} from "./state.ts";
import type { MockGenerator, MockGeneratorOptions } from "./types.ts";

/**
 * Creates a mock generator from a Valibot schema
 *
 * @example
 * ```ts
 * import * as v from "valibot";
 * import { createMockGenerator } from "@diister/valibot-mock";
 *
 * const UserSchema = v.object({ email: v.pipe(v.string(), v.email()) });
 * const users = createMockGenerator(UserSchema, { faker: { seed: 1 } });
 *
 * console.log(users.generate().email);
 * console.log(users.generateMany(3).length); // 3
 * ```
 *
 * @param schema - The Valibot schema to use for generation
 * @param options - Configuration options
 * @returns A mock generator
 * @throws {RangeError} When an option is not a usable number or date.
 * @throws {TypeError} When a semantic generator is not a function, or a locale
 * not a definition.
 */
export function createMockGenerator<TSchema extends v.GenericSchema>(
  schema: TSchema,
  options: MockGeneratorOptions = {},
): MockGenerator<TSchema> {
  const compiler = compilerFor(resolveSizes(options));
  const resolved: ResolvedOptions = resolveOptions(options);
  const faker = createFaker(options.faker);
  const memory = createMemory();
  let plan: Plan | undefined;

  function generate(
    overrides?: Partial<v.InferOutput<TSchema>>,
  ): v.InferOutput<TSchema> {
    const state = new State(resolved, faker, memory);
    try {
      plan ??= compiler.plan(schema, state);
      if (!holdsFields(overrides)) return drawOutput(schema, plan, state, 0);
      const output = drawOutput(schema, plan, state, NO_NULL | NO_UNDEFINED);
      return override(output, overrides, plan);
    } catch (error) {
      throw located(error, state, schema?.type ?? "missing");
    }
  }

  function generateMany(
    count: number,
    overrides?:
      | Partial<v.InferOutput<TSchema>>
      | ((index: number) => Partial<v.InferOutput<TSchema>>),
  ): v.InferOutput<TSchema>[] {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError(
        `Invalid count: expected a whole number of values, received ${count}`,
      );
    }
    return Array.from({ length: count }, (_unused, index) =>
      generate(typeof overrides === "function" ? overrides(index) : overrides),
    );
  }

  return {
    generate,
    generateMany,
  };
}

/**
 * Draws an input of the whole document, and turns it into an output with one
 * parse: a transformation is never applied twice.
 */
function drawOutput(
  schema: v.GenericSchema,
  plan: Plan,
  state: State,
  mode: number,
): unknown {
  const { maxAttempts, semantics } = state.options;
  const key = semantics === null ? UNNAMED : NO_KEY;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const input = run(plan, state, key, mode);
    // The root was parsed already when it has checks of its own.
    if (state.parsedBy === schema && Object.is(state.parsedInput, input)) {
      return state.parsedOutput;
    }
    if (!state.foreign && isIdentity(schema)) return input;
    if (isValid(plan, state, input, true)) return state.parsedOutput;
    // Every node vouched for its value: a transformation is what refuses it,
    // and has to be tried node by node from now on.
    state.memory.distrust = true;
  }
  throw exhausted(plan, state);
}

/** `[1, 2].map(generate)` passes an index: it overrides nothing. */
function holdsFields(overrides: unknown): boolean {
  return (
    overrides !== undefined &&
    overrides !== null &&
    Object.keys(overrides).length > 0
  );
}

function override<T>(output: T, overrides: unknown, plan: Plan): T {
  if (isPlainObject(output) && isPlainObject(overrides)) {
    return { ...output, ...overrides };
  }
  throw new MockGenerationError(
    `Cannot override fields of the generated value (schema type "${plan.schema.type}"): ` +
      "overrides are the fields of a plain object, and apply to a schema that outputs one",
    { path: "", schemaType: plan.schema.type },
  );
}
