/**
 * Faker, without the root module of its package: that one evaluates all of
 * the ~70 locales, which takes longer than everything else here together.
 * `locale/en` only loads English, and holds an instance of the same class.
 */
import type { Faker as FakerClass } from "@faker-js/faker";
import { faker } from "@faker-js/faker/locale/en";

// For its class and its definitions only: the instance is shared with the
// user's code, which may seed it.
export const Faker = faker.constructor as typeof FakerClass;
export type Faker = FakerClass;

/** The English definitions, completed by those that belong to no language. */
export const english = faker.rawDefinitions;
