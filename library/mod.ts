/**
 * Generate valid, realistic mock data from Valibot schemas, using Faker.js.
 *
 * @example Basic usage
 * ```ts
 * import * as v from "valibot";
 * import { createMockGenerator } from "@diister/valibot-mock";
 *
 * const UserSchema = v.object({
 *   firstName: v.string(),
 *   age: v.pipe(v.number(), v.integer(), v.minValue(18), v.maxValue(99)),
 *   email: v.pipe(v.string(), v.email()),
 * });
 *
 * const generator = createMockGenerator(UserSchema);
 * console.log(generator.generate());
 * // { firstName: "John", age: 25, email: "john@example.com" }
 * console.log(generator.generateMany(3).length); // 3
 * ```
 *
 * @example With a custom generator on a field
 * ```ts
 * import * as v from "valibot";
 * import { createMockGenerator, fake } from "@diister/valibot-mock";
 *
 * const ProductSchema = v.object({
 *   name: v.pipe(
 *     v.string(),
 *     v.maxLength(50),
 *     fake((faker) => faker.commerce.productName()),
 *   ),
 * });
 *
 * console.log(createMockGenerator(ProductSchema).generate());
 * ```
 *
 * @example With a locale and a seed
 * ```ts
 * import * as v from "valibot";
 * import { createMockGenerator, locales } from "@diister/valibot-mock";
 *
 * const generator = createMockGenerator(v.object({ city: v.string() }), {
 *   faker: { locale: locales.fr, seed: 42 },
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

// Export commonly used Faker locales for convenience
import {
  en,
  fr,
  es,
  de,
  it,
  ru,
  ja,
  ko,
  zh_CN as zh,
  ar,
  nl,
  sv,
  da,
  fi,
  pl,
  tr,
  th,
} from "@faker-js/faker";

/**
 * Common Faker.js locale definitions, for the `faker.locale` option. Any other
 * locale of `@faker-js/faker` works there too.
 *
 * @example
 * ```ts
 * import * as v from "valibot";
 * import { createMockGenerator, locales } from "@diister/valibot-mock";
 *
 * // One locale, or several in order of preference.
 * createMockGenerator(v.object({ city: v.string() }), {
 *   faker: { locale: [locales.de, locales.nl] },
 * });
 * ```
 */
export const locales = {
  /** English locale */
  en,
  /** French locale */
  fr,
  /** Spanish locale */
  es,
  /** German locale */
  de,
  /** Italian locale */
  it,
  /** Russian locale */
  ru,
  /** Japanese locale */
  ja,
  /** Korean locale */
  ko,
  /** Chinese (Simplified) locale */
  zh,
  /** Arabic locale */
  ar,
  /** Dutch locale */
  nl,
  /** Swedish locale */
  sv,
  /** Danish locale */
  da,
  /** Finnish locale */
  fi,
  /** Polish locale */
  pl,
  /** Turkish locale */
  tr,
  /** Thai locale */
  th,
} as const;
