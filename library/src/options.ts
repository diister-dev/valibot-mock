/** Checks the options of a generator, and builds what they describe. */
import type { LocaleDefinition } from "@faker-js/faker";
import { english, Faker } from "./faker.ts";
import { createRandomizer } from "./random.ts";
import { createSemanticTable, type SemanticTable } from "./semantics.ts";
import type { MockGeneratorOptions, ResolveNode } from "./types.ts";

/** What drawing a value reads from the options. */
export interface ResolvedOptions {
  readonly maxAttempts: number;
  /** null: the usual one of each type. */
  readonly optionalProbability: number | null;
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
    maxAttempts: readAttempts(options, "maxAttempts", 100),
    optionalProbability: readProbability(options),
    semantics: readSemantics(options),
    resolve: readHook(options),
  };
}

function readHook({
  resolve,
}: MockGeneratorOptions): ResolvedOptions["resolve"] {
  if (resolve === undefined || resolve === null) return null;
  if (typeof resolve === "function") return resolve;
  throw new TypeError(
    `Invalid option "resolve": expected a function, received ${typeof resolve}`,
  );
}

function readSemantics({
  semantics = {},
}: MockGeneratorOptions): SemanticTable | null {
  if (semantics === false) return null;
  if (typeof semantics !== "object" || semantics === null) {
    throw new TypeError(
      `Invalid option "semantics": expected false or an object, received ${String(semantics)}`,
    );
  }
  for (const [key, generator] of Object.entries(semantics)) {
    if (generator !== undefined && typeof generator !== "function") {
      throw new TypeError(
        `Invalid option "semantics": expected a function for "${key}", received ${typeof generator}`,
      );
    }
  }
  return createSemanticTable(semantics);
}

/** Largest free size of a set, a map or a record when no option tells. */
const COLLECTION_SIZE = 5;

export function resolveSizes(options: MockGeneratorOptions): Sizes {
  const array = "defaultArrayMaxLength";
  return {
    defaultStringMaxLength: readSize(options, "defaultStringMaxLength", 20),
    defaultArrayMaxLength: readSize(options, array, 10),
    // The entries of these are costlier, and told apart one by one.
    defaultCollectionMaxSize: readSize(options, array, COLLECTION_SIZE),
    maxRegexAttempts: readAttempts(options, "maxRegexAttempts", 50),
  };
}

function readFinite(name: string, value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new RangeError(
    `Invalid option "${name}": expected a finite number, received ${String(value)}`,
  );
}

/** A number of attempts below 1 means a single one. */
function readAttempts(
  options: MockGeneratorOptions,
  name: "maxAttempts" | "maxRegexAttempts",
  fallback: number,
): number {
  const { [name]: value = fallback } = options;
  return Math.max(1, Math.floor(readFinite(name, value)));
}

function readProbability({
  optionalProbability: value,
}: MockGeneratorOptions): number | null {
  if (value === undefined) return null;
  if (readFinite("optionalProbability", value) >= 0 && value <= 1) return value;
  throw new RangeError(
    `Invalid option "optionalProbability": expected a number from 0 to 1, received ${value}`,
  );
}

function readSize(
  options: MockGeneratorOptions,
  name: "defaultStringMaxLength" | "defaultArrayMaxLength",
  fallback: number,
): number {
  const { [name]: value = fallback } = options;
  if (readFinite(name, value) >= 0) return Math.floor(value);
  throw new RangeError(
    `Invalid option "${name}": expected 0 or more, received ${value}`,
  );
}

/**
 * The reference of a seeded generator without `refDate`: dates drawn around
 * the current time would make a seed give other values every day.
 */
const SEEDED_REF_DATE = Date.UTC(2025, 0, 1);

export function createFaker(
  options: MockGeneratorOptions["faker"] = {},
): Faker {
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
  for (const one of chosen) {
    if (typeof one !== "object" || one === null) {
      throw new TypeError(
        'Invalid option "faker.locale": expected a locale definition, ' +
          `e.g. locales.fr, received ${typeof one === "string" ? `"${one}"` : typeof one}`,
      );
    }
  }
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
