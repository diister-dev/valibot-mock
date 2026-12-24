import type * as v from "valibot";
import type { LocaleDefinition, Faker, Randomizer } from "@faker-js/faker";
import type { SemanticGenerator, SemanticValue } from "./semantics.ts";

/**
 * Sentinel a `resolve` hook returns to decline a node (falls through to
 * normal generation). Declining a node and resolving it to `undefined` are
 * different answers.
 *
 * @example
 * ```ts
 * import * as v from "valibot";
 * import { createMockGenerator, SKIP } from "@diister/valibot-mock";
 *
 * const PostSchema = v.object({ authorId: v.string(), title: v.string() });
 * const posts = createMockGenerator(PostSchema, {
 *   resolve: ({ path }) => (path === "authorId" ? "user-1" : SKIP),
 * });
 *
 * console.log(posts.generate().authorId); // "user-1"
 * ```
 */
export const SKIP: unique symbol = Symbol("valibot-mock/skip");

/**
 * A single schema node offered to the caller's `resolve` hook.
 */
export interface ResolveNode {
  /**
   * The schema at this node, already unwrapped so validation constraints
   * (e.g. a RegExp `requirement`) are visible in `schema.pipe`. Typed
   * `unknown` — reading it means reading valibot internals; narrow it yourself.
   *
   * A schema that is used as it is can be recognised by identity, wherever it
   * appears: `node.schema === UserId`. Piped again, it is not: go by `path`.
   */
  schema: unknown;
  /**
   * Dot-separated path from the root (`""` at the root), indices included
   * (`"users.0.id"`). Wrapper nodes (`optional`, `union`…) share the path of
   * the value they wrap and are offered first, so the first match wins. The
   * options of an `intersect` are offered as the one schema they combine into.
   *
   * The values of a record are named by their key (`"scores.alice"`), the
   * items of a set and the values of a map by their rank (`"tags.0"`). The
   * keys of a record or a map have the path of the collection.
   */
  path: string;
  /**
   * The generator's faker instance, already seeded. Any randomness inside the
   * hook (e.g. picking one of N existing ids) should go through it so a seed
   * keeps the whole generation reproducible.
   */
  faker: Faker;
}

/**
 * Configuration for the mock generator
 */
export interface MockGeneratorOptions {
  /**
   * Faker configuration
   */
  faker?: {
    /**
     * One locale, or several in order of preference. English fills in for
     * what they lack, and is the default.
     */
    locale?: LocaleDefinition | LocaleDefinition[];
    /** The source of entropy, a Mersenne Twister by default. */
    randomizer?: Randomizer;
    /**
     * Makes the generated values reproducible, dates included. Two generators
     * with the same seed draw the same values, ids included.
     */
    seed?: number;
    /**
     * The date that generated dates are drawn around, the "now" of the
     * generator.
     * @default 2025-01-01T00:00:00.000Z with a `seed`, so that it gives the
     * same values over time; the current time otherwise
     */
    refDate?: Date | string | number;
  };

  /**
   * Maximum number of attempts to generate a valid value for one schema node
   * before throwing a `MockGenerationError`. Below 1 means 1.
   * @default 100
   */
  maxAttempts?: number;

  /**
   * Maximum number of draws for a regex-backed string (`v.regex()`,
   * `v.ulid()`, `v.hexColor()`…). Each draw is checked against the pattern
   * and the length bounds; when none matches, generation fails at once with a
   * `MockGenerationError` naming the field and the pattern, instead of
   * retrying the whole value `maxAttempts` times. Below 1 means 1. A pattern
   * prone to catastrophic backtracking can be slow, as in valibot itself.
   * @default 50
   */
  maxRegexAttempts?: number;

  /**
   * Longest array drawn, whatever larger maximum its schema allows. A larger
   * minimum of the schema wins. Nested recursive schemas get shorter ones.
   * Sets, maps and records follow it when it is given, and hold 5 members at
   * most when it is not.
   * @default 10
   */
  defaultArrayMaxLength?: number;

  /**
   * Longest string drawn where neither the schema nor the name of the field
   * describes one, whatever larger maximum the schema allows. A larger minimum
   * of the schema wins.
   * @default 20
   */
  defaultStringMaxLength?: number;

  /**
   * How likely what may be `undefined` or left out (`optional`,
   * `exactOptional`, `undefinedable`, `nullish`) is given a value, from 0 to
   * 1: with 1 every optional field is there, with 0 none is. A preference
   * only: a check may need something else, and recursive schemas stop where
   * they do without it.
   * @default 0.5, and 1/3 for `nullish`
   */
  optionalProbability?: number;

  /**
   * Semantic field-name generation: an entry key like `firstname`, `price` or
   * `createdAt` yields a realistic value, and the fields of one object agree
   * with each other (an email address made from the name, an end after its
   * start). `false` disables all of it.
   *
   * A record EXTENDS or overrides the built-in table. Its keys are normalized
   * (see `normalizeSemanticKey`): `first_name` and `firstName` are the same
   * one. A generator may return a string, a number, a bigint, a boolean or a
   * date, used on fields of that type. One given for a built-in key also
   * serves the names that come down to it (`email` for `customerEmail`); any
   * other key only matches a whole name. `undefined` removes a key.
   *
   * Explicit `fake()` metadata and validator pipes (`v.email()`,
   * `v.regex()`, `v.minValue()`…) always take precedence: a generator given
   * for `email` is not used on a `v.email()`.
   * @default built-in table (DEFAULT_SEMANTICS for strings)
   */
  semantics?:
    | false
    | Readonly<Record<string, SemanticGenerator<SemanticValue> | undefined>>;

  /**
   * Caller-side hook consulted at every node (any depth), ranked above
   * fake() and semantics. Return {@link SKIP} to fall through; a resolved
   * value is validated like generated ones and its subtree is not visited.
   *
   * The value is an INPUT of the node's schema: its transformations are
   * applied to it. `undefined` sets an optional entry to `undefined`, where
   * the generator would leave it out.
   */
  resolve?: (node: ResolveNode) => unknown;
}

/**
 * What a `fake()` generator is told about the node it generates.
 */
export interface GenerationContext {
  /**
   * Dot-separated location from the root (indices included, `""` at the
   * root): the same string as {@link ResolveNode.path}.
   */
  path: string;
}

/**
 * Main interface for the mock generator
 */
export interface MockGenerator<TSchema extends v.GenericSchema> {
  /**
   * Generate a single mocked value based on the schema.
   *
   * @param overrides Values that REPLACE the corresponding top-level fields
   * of the generated object — the first-class way to inject
   * referential-integrity values (existing ids), fixed enums, or any
   * caller-controlled value. They replace fields of the OUTPUT, after every
   * transformation, are NOT validated, and the other fields do not follow
   * them: use the `resolve` option for that, or for deeper values. A schema
   * that may be empty
   * (`nullable`, `optional`) then yields an object; one that outputs anything
   * else than a plain object throws a `MockGenerationError`.
   */
  generate(overrides?: Partial<v.InferOutput<TSchema>>): v.InferOutput<TSchema>;

  /**
   * Generate multiple mocked values.
   *
   * @param count How many: a whole number, or else a `RangeError` is thrown.
   * @param overrides Applied to every item, or a function producing per-index
   * overrides (e.g. a distinct existing id per row).
   */
  generateMany(
    count: number,
    overrides?:
      | Partial<v.InferOutput<TSchema>>
      | ((index: number) => Partial<v.InferOutput<TSchema>>),
  ): v.InferOutput<TSchema>[];
}

/**
 * Type for custom fake generator function. Its result is an INPUT of the
 * schema it is attached to: it is validated, then goes through the
 * transformations of the schema.
 */
export type FakeGeneratorFn<T> = (
  faker: Faker,
  context: GenerationContext,
) => T;
