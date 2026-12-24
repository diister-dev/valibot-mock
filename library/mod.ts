/**
 * Generate valid, realistic mock data from Valibot schemas, using Faker.js.
 *
 * Email addresses look real, and may belong to someone: never send mail to
 * them.
 *
 * @example Basic usage
 * ```ts
 * import * as v from "valibot";
 * import { createMockGenerator } from "@diister/valibot-mock";
 *
 * const UserSchema = v.object({
 *   firstName: v.string(),
 *   lastName: v.string(),
 *   age: v.pipe(v.number(), v.integer(), v.minValue(18), v.maxValue(99)),
 *   email: v.pipe(v.string(), v.email()),
 * });
 *
 * const generator = createMockGenerator(UserSchema);
 * console.log(generator.generate());
 * // {
 * //   firstName: "Claudine",
 * //   lastName: "Moore",
 * //   age: 66,
 * //   email: "Claudine.Moore18@hotmail.com",
 * // }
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

export * from "./core.ts";
export { locales } from "./src/locales.ts";
