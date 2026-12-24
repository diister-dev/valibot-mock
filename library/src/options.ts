/** Checks the options of a generator, and builds what they describe. */
import type { Faker as FakerInstance, LocaleDefinition } from "@faker-js/faker";
import { english, Faker } from "./faker.ts";
import { createRandomizer } from "./random.ts";
import { createSemanticTable, type SemanticTable } from "./semantics.ts";
import type { MockGeneratorOptions, ResolveNode } from "./types.ts";

/** What drawing a value reads from the options. */
export interface ResolvedOptions {
  readonly maxAttempts: number;
  /** null: names say nothing. */
  readonly semantics: SemanticTable | null;
  /** null: no hook. */
  readonly resolve: ((node: ResolveNode) => unknown) | null;
}

/** What a plan depends on: see compile.ts. */
export interface Sizes {
  defaultStringMaxLength: number;
  defaultArrayMaxLength: number;
  defaultCollectionMaxSize: number;
  maxRegexAttempts: number;
}

export function resolveOptions(options: MockGeneratorOptions): ResolvedOptions {
  return {
    maxAttempts: readAttempts("maxAttempts", options.maxAttempts, 100),
    semantics:
      options.semantics === false
        ? null
        : createSemanticTable(options.semantics),
    resolve: options.resolve ?? null,
  };
}

/** Largest free size of a set, a map or a record when no option tells. */
const COLLECTION_SIZE = 5;

export function resolveSizes(options: MockGeneratorOptions): Sizes {
  return {
    defaultStringMaxLength: readSize(
      "defaultStringMaxLength",
      options.defaultStringMaxLength,
      20,
    ),
    defaultArrayMaxLength: readSize(
      "defaultArrayMaxLength",
      options.defaultArrayMaxLength,
      10,
    ),
    // The entries of these are costlier, and told apart one by one.
    defaultCollectionMaxSize: readSize(
      "defaultArrayMaxLength",
      options.defaultArrayMaxLength,
      COLLECTION_SIZE,
    ),
    maxRegexAttempts: readAttempts(
      "maxRegexAttempts",
      options.maxRegexAttempts,
      50,
    ),
  };
}

function readFinite(name: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(
      `Invalid option "${name}": expected a finite number, received ${String(value)}`,
    );
  }
  return value;
}

/** A number of attempts below 1 means a single one. */
function readAttempts(
  name: string,
  value: number | undefined,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  return Math.max(1, Math.floor(readFinite(name, value)));
}

function readSize(
  name: string,
  value: number | undefined,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  const size = Math.floor(readFinite(name, value));
  if (size < 0) {
    throw new RangeError(
      `Invalid option "${name}": expected 0 or more, received ${value}`,
    );
  }
  return size;
}

/**
 * The reference of a seeded generator without `refDate`: dates drawn around
 * the current time would make a seed give other values every day.
 */
const SEEDED_REF_DATE = Date.UTC(2025, 0, 1);

export function createFaker(
  options: MockGeneratorOptions["faker"] = {},
): FakerInstance {
  const { locale, randomizer, seed, refDate } = options;
  const faker = new Faker({
    locale: localeChain(locale),
    randomizer: randomizer ?? createRandomizer(),
  });
  // Faker's constructor ignores a seed it did not ask for.
  if (seed !== undefined) faker.seed(readSeed(seed));
  if (refDate !== undefined) faker.setDefaultRefDate(readDate(refDate));
  else if (seed !== undefined) faker.setDefaultRefDate(SEEDED_REF_DATE);
  return faker;
}

/** Faker takes arrays of numbers too, though the option does not say so. */
function readSeed(seed: number): number {
  if (Array.isArray(seed)) {
    for (const part of seed) readFinite("faker.seed", part);
    return seed as unknown as number;
  }
  return readFinite("faker.seed", seed);
}

function readDate(value: Date | string | number): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(
      `Invalid option "faker.refDate": ${String(value)} is not a date`,
    );
  }
  return date;
}

/**
 * Definitions of a single locale completed by {@link localeChain}. Faker
 * merges a list again on every construction; it never writes to the result.
 */
const completed = new WeakMap<LocaleDefinition, LocaleDefinition>();

/**
 * The locales of the user, then English for what they lack, then what belongs
 * to no language, such as MIME types.
 */
function localeChain(
  locale: LocaleDefinition | LocaleDefinition[] = english,
): LocaleDefinition | LocaleDefinition[] {
  const chosen = Array.isArray(locale) ? locale : [locale];
  const [first = english] = chosen;
  if (chosen.length > 1) return [...new Set([...chosen, english])];
  if (first === english) return english;
  let merged = completed.get(first);
  if (merged === undefined) {
    merged = new Faker({ locale: [first, english] }).rawDefinitions;
    completed.set(first, merged);
  }
  return merged;
}
