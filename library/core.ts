/**
 * The whole package but `locales`: without those 17 locales of Faker.js to
 * evaluate, it takes a bit more than half the time to import. A bundle is the
 * same with either: unused locales are left out of it.
 *
 * @example With another locale than English
 * ```ts
 * import * as v from "valibot";
 * import { faker as french } from "@faker-js/faker/locale/fr";
 * import { createMockGenerator } from "@diister/valibot-mock/core";
 *
 * const generator = createMockGenerator(v.object({ city: v.string() }), {
 *   faker: { locale: french.rawDefinitions },
 * });
 *
 * console.log(generator.generate());
 * ```
 *
 * @module
 */

export { createMockGenerator } from "./src/generator.ts";

// Re-export utility types and functions
export type { FakeGeneratorFn } from "./src/types.ts";
export { SKIP } from "./src/types.ts";
export type {
  ResolveNode,
  GenerationContext,
  MockGeneratorOptions,
  MockGenerator,
} from "./src/types.ts";
export { fake } from "./src/fake.ts";
export { MockGenerationError } from "./src/errors.ts";
export type { MockGenerationErrorDetails } from "./src/errors.ts";
export type { SemanticGenerator, SemanticValue } from "./src/semantics.ts";
export { DEFAULT_SEMANTICS, normalizeSemanticKey } from "./src/semantics.ts";
