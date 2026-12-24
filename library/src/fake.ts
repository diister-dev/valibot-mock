import * as v from "valibot";
import { type AnySchema, factsOf, isAltering, isSchema } from "./schema.ts";
import type { FakeGeneratorFn } from "./types.ts";

/**
 * Where the generator is kept in the metadata of a schema. A global symbol: a
 * schema may have been built with another copy of the library.
 */
const FAKE_GENERATOR = Symbol.for("fake_generator");

/**
 * Creates a custom fake generator for a schema.
 * This function uses Valibot's metadata system to attach custom generation logic.
 *
 * The value the generator returns is an INPUT of the schema: it is validated,
 * and the transformations of the pipe are applied to it, wherever `fake()`
 * stands in the pipe. TypeScript does not check its type. A generator that
 * throws, or whose values are never valid, makes the generation throw a
 * `MockGenerationError`.
 *
 * @example Basic usage
 * ```ts
 * import * as v from "valibot";
 * import { fake } from "@diister/valibot-mock";
 *
 * const schema = v.pipe(
 *   v.string(),
 *   v.maxLength(50),
 *   fake((faker) => faker.person.firstName())
 * );
 * ```
 *
 * @example With context
 * ```ts
 * import * as v from "valibot";
 * import { fake } from "@diister/valibot-mock";
 *
 * const schema = v.pipe(
 *   v.string(),
 *   fake((faker, context) => {
 *     console.log('Current path:', context.path);
 *     return faker.internet.email();
 *   })
 * );
 * ```
 *
 * @param generator - Function that receives faker instance and context, returns the generated value
 * @throws {TypeError} When the generator is not a function.
 * @returns A metadata transformation that can be used in a Valibot pipe
 */
export function fake<TInput>(
  generator: FakeGeneratorFn<unknown>,
): v.MetadataAction<TInput, Record<string | symbol, unknown>> {
  if (typeof generator !== "function") {
    throw new TypeError(
      `fake() expects a function that returns a value, received ${typeof generator}`,
    );
  }
  return v.metadata({ [FAKE_GENERATOR]: generator });
}

export interface FakeGenerators {
  /** Returns inputs of the schema. */
  own: FakeGeneratorFn<unknown> | null;
  /**
   * Attached to a schema of the pipe that receives a transformed value: what
   * it returns may be no input of the whole.
   */
  later: FakeGeneratorFn<unknown> | null;
}

const NONE: FakeGenerators = { own: null, later: null };

export function fakesOf(schema: AnySchema): FakeGenerators {
  if (!Array.isArray(schema.pipe)) return NONE;
  const facts = factsOf(schema);
  if (facts.fakes === undefined) {
    const fakes: FakeGenerators = { own: null, later: null };
    collect(schema, fakes, "own");
    facts.fakes = fakes;
  }
  return facts.fakes;
}

/** The last generator of a pipe wins, and an outer pipe over a nested one. */
function collect(
  schema: AnySchema,
  into: FakeGenerators,
  slot: keyof FakeGenerators,
): void {
  let altered = false;
  for (const item of schema.pipe) {
    if (isSchema(item)) {
      if (Array.isArray(item.pipe))
        collect(item, into, altered ? "later" : slot);
    } else if (item.kind === "metadata") {
      const generator = item.metadata?.[FAKE_GENERATOR];
      if (typeof generator === "function") into[slot] = generator;
    } else if (isAltering(item)) altered = true;
  }
}

/** The generator of the inputs of a schema, or null. */
export function getFakeGenerator(
  schema: AnySchema,
): FakeGeneratorFn<unknown> | null {
  return fakesOf(schema).own;
}
