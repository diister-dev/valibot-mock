import * as v from "valibot";
import { Faker, base, en } from "@faker-js/faker";
import type { LocaleDefinition } from "@faker-js/faker";
import RandExp from "randexp";

import type {
  MockGeneratorOptions,
  MockGenerator,
  ResolvedMockGeneratorOptions,
} from "./types.ts";
import { SKIP } from "./types.ts";
import { getFakeGenerator } from "./fake.ts";
import { DEFAULT_SEMANTICS, resolveSemantic } from "./semantics.ts";
import { estimateMinLength, regexToStringMinMax } from "./regex-parser.ts";
import { MockGenerationError } from "./errors.ts";

const VOID = Symbol("void");

/**
 * A compiled RandExp whose draws go through whichever faker is generating
 * right now.
 *
 * RandExp draws from Math.random() internally, silently defeating
 * `faker: { seed }` for every regex-backed value. Its instance `randInt`
 * overrides the prototype's, so draws are routed through `faker`, which the
 * caller sets before each `gen()`: one instance serves every generator and
 * every seed, and a cached instance never draws from a stale faker.
 *
 * `_expand` rebuilds a character class's range on every character drawn
 * from it; the expansion depends on the token alone, so it is computed once
 * per token.
 */
interface SharedRandExp {
  randexp: RandExp;
  faker: Faker | null;
}

function createSharedRandExp(pattern: string, max: number): SharedRandExp {
  const shared: SharedRandExp = { randexp: new RandExp(pattern), faker: null };
  const internals = shared.randexp as unknown as {
    max: number;
    randInt: (a: number, b: number) => number;
    _expand: (token: object) => unknown;
  };
  internals.max = max;
  internals.randInt = (a, b) => shared.faker!.number.int({ min: a, max: b });
  const expand = internals._expand.bind(shared.randexp);
  const expanded = new WeakMap<object, unknown>();
  internals._expand = (token) => {
    let range = expanded.get(token);
    if (range === undefined) {
      range = expand(token);
      expanded.set(token, range);
    }
    return range;
  };
  return shared;
}

const schemaHandlers = {
  union: (schema: any, faker: Faker, context: any, options: any) => {
    const ending = recursionExhausted(context, options)
      ? schema.options.filter((option: any) => !reachesLazy(option))
      : [];
    const pool = ending.length > 0 ? ending : schema.options;
    const choice = faker.number.int({ min: 0, max: pool.length - 1 });
    return handleSchema(pool[choice], faker, context, options);
  },

  optional: (schema: any, faker: Faker, context: any, options: any) => {
    if (stopsHere(schema.wrapped, context, options)) return VOID;
    const shouldBePresent = faker.datatype.boolean();
    if (shouldBePresent) {
      return handleSchema(schema.wrapped, faker, context, options);
    }
    return VOID;
  },

  object: (schema: any, faker: Faker, context: any, options: any) => {
    const result: Record<string, any> = {};
    for (const key in schema.entries) {
      const fieldSchema = schema.entries[key];
      const fieldContext = {
        ...context,
        path: context.path ? `${context.path}.${key}` : key,
      };
      const value = handleSchema(fieldSchema, faker, fieldContext, options);
      if (value !== VOID) {
        result[key] = value;
      }
    }
    return result;
  },

  array: (schema: any, faker: Faker, context: any, options: any) => {
    const minLength =
      schema.pipe?.find((pipe: any) => pipe.type === "min_length")
        ?.requirement ?? 0;
    const explicitMaxLength = schema.pipe?.find(
      (pipe: any) => pipe.type === "max_length",
    )?.requirement;

    const maxLength = Math.max(
      minLength,
      Math.min(
        explicitMaxLength ?? options.defaultArrayMaxLength,
        options.defaultArrayMaxLength,
      ),
    );
    const length = stopsHere(schema.item, context, options)
      ? minLength
      : faker.number.int({ min: minLength, max: maxLength });
    const result = [];
    for (let i = 0; i < length; i++) {
      // Index in the path so per-path resolve hooks can address individual
      // items ("refs.0"); the semantic tier ignores numeric segments.
      const itemContext = {
        ...context,
        path: context.path ? `${context.path}.${i}` : `${i}`,
      };
      result.push(handleSchema(schema.item, faker, itemContext, options));
    }
    return result;
  },

  literal: (schema: any) => schema.literal,

  enum: (schema: any, faker: Faker) => {
    const values = Object.values(schema.enum);
    const choice = faker.number.int({ min: 0, max: values.length - 1 });
    return values[choice];
  },

  picklist: (schema: any, faker: Faker) => {
    const choice = faker.number.int({ min: 0, max: schema.options.length - 1 });
    return schema.options[choice];
  },

  string: (schema: any, faker: Faker, context: any, options: any) => {
    const explicitMaxLength = schema.pipe?.find(
      (pipe: any) => pipe.type === "max_length",
    )?.requirement;
    const maxLength = explicitMaxLength ?? options.defaultStringMaxLength;
    const minLength =
      schema.pipe?.find((pipe: any) => pipe.type === "min_length")
        ?.requirement ?? 0;
    // Any validation action carrying a RegExp requirement can drive the
    // regex-based generator — not only `v.regex()`. Valibot ships many
    // regex-backed actions with their own type names (`hex_color`,
    // `iso_date`, `ulid`, `slug`, `hexadecimal`, `nanoid`, …); matching on
    // `type === 'regex'` alone made them fall through to the random-string
    // fallback, which then failed validation until maxAttempts exhausted.
    // Actions with a dedicated faker path above (email/url/uuid/ip,
    // iso_timestamp) return before this branch is reached.
    const regex =
      schema.pipe?.find(
        (pipe: any) =>
          pipe.kind === "validation" && pipe.requirement instanceof RegExp,
      )?.requirement ?? null;
    const isoTimestamp =
      schema.pipe?.find((pipe: any) => pipe.type === "iso_timestamp")
        ?.requirement ?? false;

    // Check for specific validation pipes
    const emailPipe = schema.pipe?.find((pipe: any) => pipe.type === "email");
    const urlPipe = schema.pipe?.find((pipe: any) => pipe.type === "url");
    const uuidPipe = schema.pipe?.find((pipe: any) => pipe.type === "uuid");
    const ipPipe = schema.pipe?.find((pipe: any) => pipe.type === "ip");

    // Generate specific formats
    if (emailPipe) {
      return faker.internet.email();
    }

    if (urlPipe) {
      return faker.internet.url();
    }

    if (uuidPipe) {
      return faker.string.uuid();
    }

    if (ipPipe) {
      return faker.internet.ip();
    }

    if (isoTimestamp) {
      return faker.date.past().toISOString();
    }

    if (regex) {
      return generateRegexString(
        regex,
        minLength,
        explicitMaxLength,
        faker,
        context,
        options,
      );
    }

    // Semantic tier: an unconstrained string whose ENTRY KEY carries meaning
    // (firstname, email, city…) gets a realistic value. Runs after every
    // validator-driven branch above (constraints win) and before the random
    // fallback. Length bounds: only an EXPLICIT max_length constrains a
    // semantic value — the DEFAULT cap exists to bound random noise, not to
    // mutilate realistic values (a truncated email is invalid). Out of
    // bounds → REGENERATE a few times, else fall through to the random
    // generator (never emit a truncated/invalid value).
    if (options.semantics) {
      // Numeric segments are array/tuple indices, not keys: for "email.0" the
      // meaningful key is still "email", so items inherit the enclosing key's semantic.
      const key =
        typeof context?.path === "string"
          ? context.path
              .split(".")
              .filter((segment: string) => !/^\d+$/.test(segment))
              .pop()
          : undefined;
      const semantic = resolveSemantic(key, options.semantics);
      if (semantic) {
        for (let attempt = 0; attempt < 5; attempt++) {
          const value = String(semantic(faker));
          if (
            value.length >= minLength &&
            (explicitMaxLength === undefined ||
              value.length <= explicitMaxLength)
          ) {
            return value;
          }
        }
      }
    }

    const length = faker.number.int({
      min: Math.max(0, minLength),
      max: Math.min(maxLength, options.defaultStringMaxLength),
    });
    return faker.string.alphanumeric(length);
  },

  number: (schema: any, faker: Faker) => {
    const minValue =
      schema.pipe?.find((pipe: any) => pipe.type === "min_value")
        ?.requirement ?? -1000;
    const maxValue =
      schema.pipe?.find((pipe: any) => pipe.type === "max_value")
        ?.requirement ?? 1000;
    const min =
      schema.pipe?.find((pipe: any) => pipe.type === "min")?.requirement ??
      minValue;
    const max =
      schema.pipe?.find((pipe: any) => pipe.type === "max")?.requirement ??
      maxValue;
    const integer = schema.pipe?.find((pipe: any) => pipe.type === "integer");

    if (integer) {
      return faker.number.int({ min: Math.ceil(min), max: Math.floor(max) });
    }

    return faker.number.float({ min, max });
  },

  bigint: (schema: any, faker: Faker) => {
    const min =
      schema.pipe?.find((pipe: any) => pipe.type === "min")?.requirement ??
      -1000n;
    const max =
      schema.pipe?.find((pipe: any) => pipe.type === "max")?.requirement ??
      1000n;

    const numMin = typeof min === "bigint" ? Number(min) : -1000;
    const numMax = typeof max === "bigint" ? Number(max) : 1000;

    return BigInt(faker.number.int({ min: numMin, max: numMax }));
  },

  boolean: (_schema: any, faker: Faker) => faker.datatype.boolean(),

  date: (_schema: any, faker: Faker) => faker.date.past(),

  nullable: (schema: any, faker: Faker, context: any, options: any) => {
    const shouldBeNull =
      stopsHere(schema.wrapped, context, options) ||
      faker.datatype.boolean({ probability: 0.2 });
    if (shouldBeNull) {
      return null;
    }
    return handleSchema(schema.wrapped, faker, context, options);
  },

  // The `non_*` wrappers only narrow what their inner schema already allows,
  // so drawing from the inner schema and rejecting its empty case is enough.
  // Without these the README's claim of support was hollow: they fell through
  // to the unhandled-type fallback, which returns a random word — valid by
  // coincidence for a string, wrong for anything else.
  non_nullable: (schema: any, faker: Faker, context: any, options: any) =>
    generateNonEmpty(schema, faker, context, options, (v) => v !== null),

  non_nullish: (schema: any, faker: Faker, context: any, options: any) =>
    generateNonEmpty(
      schema,
      faker,
      context,
      options,
      (v) => v !== null && v !== undefined && v !== VOID,
    ),

  non_optional: (schema: any, faker: Faker, context: any, options: any) =>
    generateNonEmpty(
      schema,
      faker,
      context,
      options,
      (v) => v !== undefined && v !== VOID,
    ),

  nullish: (schema: any, faker: Faker, context: any, options: any) => {
    if (stopsHere(schema.wrapped, context, options)) return undefined;
    const choice = faker.number.int({ min: 0, max: 2 });
    if (choice === 0) return null;
    if (choice === 1) return undefined;
    return handleSchema(schema.wrapped, faker, context, options);
  },

  record: (schema: any, faker: Faker, context: any, options: any) => {
    const keyCount = stopsHere(schema.value, context, options)
      ? 0
      : faker.number.int({ min: 1, max: 5 });
    const result: Record<string, any> = {};

    for (let i = 0; i < keyCount; i++) {
      const key = handleSchema(schema.key, faker, context, options);
      result[key] = handleSchema(schema.value, faker, context, options);
    }

    return result;
  },

  map: (schema: any, faker: Faker, context: any, options: any) => {
    const size = faker.number.int({ min: 0, max: 5 });
    const result = new Map();

    for (let i = 0; i < size; i++) {
      const key = handleSchema(schema.key, faker, context, options);
      const value = handleSchema(schema.value, faker, context, options);
      result.set(key, value);
    }

    return result;
  },

  set: (schema: any, faker: Faker, context: any, options: any) => {
    const size = faker.number.int({ min: 0, max: 5 });
    const result = new Set();

    for (let i = 0; i < size; i++) {
      result.add(handleSchema(schema.value, faker, context, options));
    }

    return result;
  },

  tuple: (schema: any, faker: Faker, context: any, options: any) => {
    return schema.items.map((itemSchema: any, index: number) => {
      const itemContext = {
        ...context,
        path: context.path ? `${context.path}.${index}` : `${index}`,
      };
      return handleSchema(itemSchema, faker, itemContext, options);
    });
  },

  variant: (schema: any, faker: Faker, context: any, options: any) => {
    const options_list = Object.values(schema.options);
    const choice = faker.number.int({ min: 0, max: options_list.length - 1 });
    return handleSchema(options_list[choice], faker, context, options);
  },

  intersect: (schema: any, faker: Faker, context: any, options: any) => {
    // Pour l'intersection, on génère et merge les résultats
    const results = schema.options.map((optionSchema: any) =>
      handleSchema(optionSchema, faker, context, options),
    );

    // Si tous sont des objets, on les merge
    if (
      results.every(
        (r: any) => typeof r === "object" && r !== null && !Array.isArray(r),
      )
    ) {
      return Object.assign({}, ...results);
    }

    return results[0];
  },

  lazy: (schema: any, faker: Faker, context: any, options: any) =>
    handleSchema(
      resolveLazy(schema),
      faker,
      { ...context, lazyDepth: (context.lazyDepth ?? 0) + 1 },
      options,
    ),

  custom: (_schema: any, faker: Faker) => faker.lorem.word(),
  brand: (schema: any, faker: Faker, context: any, options: any) => {
    // Brand schemas wrap another schema in the 'name' property
    return handleSchema(schema.name, faker, context, options);
  },
  unknown: (_schema: any, faker: Faker) => faker.lorem.word(),
  any: (_schema: any, faker: Faker) => faker.lorem.word(),

  null: () => null,
  undefined: () => undefined,
  void: () => undefined,
  never: () => {
    throw new Error("Never schema cannot be generated");
  },

  file: (_schema: any, faker: Faker) => {
    const fileName = faker.system.fileName();
    const content = faker.lorem.paragraphs();
    const blob = new Blob([content], { type: "text/plain" });
    return new File([blob], fileName, { type: "text/plain" });
  },

  blob: (_schema: any, faker: Faker) => {
    const content = faker.lorem.paragraphs();
    return new Blob([content], { type: "text/plain" });
  },
};

// loose/strict objects expose the same .entries shape as object — identical
// generation (a loose object's mock needs no extra unknown keys; a strict
// object's mock must not have any).
(schemaHandlers as Record<string, unknown>)["loose_object"] =
  schemaHandlers["object"];
(schemaHandlers as Record<string, unknown>)["strict_object"] =
  schemaHandlers["object"];

function recursionExhausted(context: any, options: any): boolean {
  return (context.lazyDepth ?? 0) >= options.maxRecursionDepth;
}

function stopsHere(inner: any, context: any, options: any): boolean {
  return recursionExhausted(context, options) && reachesLazy(inner);
}

/**
 * Whether generating `schema` can enter a lazy schema: once the recursion
 * bound is reached, the generator takes the branches for which this is false.
 */
const lazyReach = new WeakMap<object, boolean>();

function reachesLazy(schema: any, visiting: Set<object> = new Set()): boolean {
  if (typeof schema !== "object" || schema === null) return false;
  if (schema.type === "lazy") return true;
  const known = lazyReach.get(schema);
  if (known !== undefined) return known;
  if (visiting.has(schema)) return false;
  visiting.add(schema);
  const children = [
    schema.wrapped,
    schema.item,
    schema.key,
    schema.value,
    schema.name,
    ...(Array.isArray(schema.options)
      ? schema.options
      : Object.values(schema.options ?? {})),
    ...(Array.isArray(schema.items) ? schema.items : []),
    ...Object.values(schema.entries ?? {}),
    ...(Array.isArray(schema.pipe)
      ? schema.pipe.filter((item: any) => item?.kind === "schema")
      : []),
  ];
  const reaches = children.some((child) => reachesLazy(child, visiting));
  visiting.delete(schema);
  lazyReach.set(schema, reaches);
  return reaches;
}

/**
 * What a lazy schema's getter returns, resolved once when the getter takes
 * no argument: such a getter cannot depend on the value, and is taken to
 * return the same schema every call — the assumption the stability judgement
 * makes too. A recursive schema (a condition tree whose `and` holds more
 * conditions) rebuilt its whole definition for every node it generated.
 * A getter that reads its argument is still called every time.
 */
const resolvedLazies = new WeakMap<object, unknown>();

function resolveLazy(schema: any): unknown {
  if (schema.getter.length > 0) return schema.getter({});
  let resolved = resolvedLazies.get(schema);
  if (resolved === undefined) {
    resolved = schema.getter({});
    resolvedLazies.set(schema, resolved);
  }
  return resolved;
}

/**
 * Draws a string matching `regex` within the length bounds, or throws a
 * {@link MockGenerationError} naming the field and the pattern.
 *
 * Every draw is checked against the pattern and the bounds HERE, so a
 * pattern the generator cannot reach fails after `maxRegexAttempts` cheap
 * draws instead of feeding the whole-value retry loop: that loop re-parsed
 * the pattern and re-drew up to `maxAttempts` times per value, which on an
 * out-of-reach pattern cost seconds per field.
 */
function generateRegexString(
  regex: RegExp,
  minLength: number,
  explicitMaxLength: number | undefined,
  faker: Faker,
  context: any,
  options: ResolvedMockGeneratorOptions,
): string {
  const path = typeof context?.path === "string" ? context.path : "";
  const upperBound = explicitMaxLength ?? Number.POSITIVE_INFINITY;
  if (minLength > upperBound) {
    throw new MockGenerationError(
      `Cannot generate a string at "${path}": minLength ${minLength} exceeds maxLength ${upperBound}`,
      { path, schemaType: "string", pattern: String(regex) },
    );
  }

  const plan = regexPlan(
    regex,
    minLength,
    explicitMaxLength,
    options.defaultStringMaxLength,
  );
  if ("infeasible" in plan) {
    throw new MockGenerationError(
      `Cannot generate a string at "${path}" matching ${String(regex)}: ` +
        `the pattern needs at least ${plan.infeasible.actualMinLength} characters, maxLength is ${plan.infeasible.maxLength}`,
      { path, schemaType: "string", pattern: String(regex) },
    );
  }

  const { sources, matcher } = plan;
  for (let attempt = 0; attempt < options.maxRegexAttempts; attempt++) {
    const source =
      sources[faker.number.int({ min: 0, max: sources.length - 1 })]!;
    source.faker = faker;
    let value: string;
    try {
      value = source.randexp.gen();
    } finally {
      source.faker = null;
    }
    if (
      value.length >= minLength &&
      value.length <= upperBound &&
      matcher.test(value)
    ) {
      return value;
    }
  }
  throw new MockGenerationError(
    `Cannot generate a string at "${path}" matching ${String(regex)}` +
      ` (length ${minLength}..${explicitMaxLength ?? "any"}) in ${options.maxRegexAttempts} attempts` +
      ` ; the pattern is out of the generator's reach (lookarounds, backreferences…);` +
      ` give the field a fake() or a resolve() hook`,
    { path, schemaType: "string", pattern: String(regex) },
  );
}

type RegexPlan =
  | { sources: SharedRandExp[]; matcher: RegExp }
  | { infeasible: { actualMinLength: number; maxLength: number } };

/**
 * Everything a regex-backed string needs before its first draw, keyed by the
 * pattern and the bounds: parsing the pattern, fitting it to the bounds and
 * compiling the RandExp sources was most of a value's cost when it ran once
 * per value. Bounded like the transform cache it sits on, so a generator fed
 * unbounded distinct patterns cannot grow it forever.
 */
const REGEX_PLANS = new Map<string, RegexPlan>();
const REGEX_PLANS_LIMIT = 512;

function regexPlan(
  regex: RegExp,
  minLength: number,
  explicitMaxLength: number | undefined,
  defaultStringMaxLength: number,
): RegexPlan {
  const key = JSON.stringify([
    regex.source,
    regex.flags,
    minLength,
    explicitMaxLength ?? null,
    defaultStringMaxLength,
  ]);
  const cached = REGEX_PLANS.get(key);
  if (cached) return cached;
  const plan = buildRegexPlan(
    regex,
    minLength,
    explicitMaxLength,
    defaultStringMaxLength,
  );
  if (REGEX_PLANS.size >= REGEX_PLANS_LIMIT) {
    const oldest = REGEX_PLANS.keys().next().value;
    if (oldest !== undefined) REGEX_PLANS.delete(oldest);
  }
  REGEX_PLANS.set(key, plan);
  return plan;
}

function buildRegexPlan(
  regex: RegExp,
  minLength: number,
  explicitMaxLength: number | undefined,
  defaultStringMaxLength: number,
): RegexPlan {
  // Without an explicit maxLength the default cap only keeps random noise
  // short: a pattern whose structure needs more (a 26-char ULID) still gets
  // its minimum.
  const structuralMin = estimateMinLength(regex);
  const maxLength =
    explicitMaxLength ??
    Math.max(defaultStringMaxLength, structuralMin, minLength);

  const result = regexToStringMinMax(regex, minLength, maxLength, {
    preferLazy: false,
    generateCandidates: true,
    candidateCount: 5,
  });
  if (result.infeasible) {
    return {
      infeasible: { actualMinLength: result.actualMinLength, maxLength },
    };
  }

  // Sources to draw from: the fixed-repetition candidates (exact lengths)
  // and the budget-fitted pattern when it fits the bounds.
  const sources: SharedRandExp[] = [];
  const addSource = (pattern: string, max: number) => {
    sources.push(createSharedRandExp(pattern, max));
  };
  for (const candidate of result.candidates ?? []) {
    if (candidate.minLength <= maxLength) {
      addSource(candidate.regex, candidate.maxLength ?? maxLength);
    }
  }
  if (result.isExact || sources.length === 0) {
    addSource(result.transformed, result.actualMaxLength ?? maxLength);
  }

  // `test` on a global or sticky regex is stateful (`lastIndex`).
  const matcher = new RegExp(regex.source, regex.flags.replace(/[gy]/g, ""));
  return { sources, matcher };
}

/**
 * Draws from a wrapper's inner schema until the result is not its empty case,
 * which is exactly what the `non_*` schemas exist to exclude.
 *
 * Retries rather than unwrapping twice: the inner schema may be a union or a
 * `nullable` whose empty branch is chosen at random, so drawing again is the
 * only reliable way to honour the constraint.
 */
function generateNonEmpty(
  schema: any,
  faker: Faker,
  context: any,
  options: any,
  accept: (value: unknown) => boolean,
): unknown {
  for (let attempt = 0; attempt < options.maxAttempts; attempt++) {
    const value = handleSchema(schema.wrapped, faker, context, options);
    if (accept(value)) return value;
  }
  throw new Error(
    `Could not generate a non-empty value for ${schema.type} in ${options.maxAttempts} attempts`,
  );
}

/**
 * Transformations that leave a value they already produced unchanged, so a
 * second parse of their output returns it as is.
 */
const IDEMPOTENT_TRANSFORMATIONS = new Set([
  "brand",
  "readonly",
  "trim",
  "trim_start",
  "trim_end",
  "to_lower_case",
  "to_upper_case",
]);

/** Types whose parse returns its input, given a stable pipe. */
const LEAF_TYPES = new Set([
  "string",
  "number",
  "bigint",
  "boolean",
  "date",
  "literal",
  "picklist",
  "enum",
  "null",
  "undefined",
  "void",
  "any",
  "unknown",
  "custom",
  "file",
  "blob",
]);

const WRAPPER_TYPES = new Set([
  "optional",
  "nullable",
  "nullish",
  "non_nullable",
  "non_nullish",
  "non_optional",
]);

const OBJECT_TYPES = new Set(["object", "loose_object", "strict_object"]);

/**
 * Whether parsing a value this schema already output returns that value
 * unchanged — so a parent that composed it from such values need not parse
 * it again.
 *
 * Conservative: an unknown type, a transformation that is not idempotent, a
 * union whose options a value could satisfy more than one of (see
 * {@link optionsAreExclusive}), an intersect, map or set all answer false.
 * A lazy schema whose getter takes no argument is judged on what the getter
 * returns, once: such a getter ignores the value, and is taken to return
 * the same schema every call. Recursion through a lazy schema is assumed
 * stable while it is being judged (the answer is the greatest fixpoint).
 */
const stability = new WeakMap<object, boolean>();

/** Nodes judged stable during the current top-level judgement. */
let judgedStable: object[] | null = null;

function isStable(schema: any): boolean {
  if (!schema || typeof schema !== "object") return false;
  const known = stability.get(schema);
  if (known !== undefined) return known;
  const topLevel = judgedStable === null;
  if (topLevel) judgedStable = [];
  try {
    stability.set(schema, true);
    const stable = judgeStability(schema);
    stability.set(schema, stable);
    if (stable) judgedStable!.push(schema);
    // Every rule is a conjunction over the children, so a node judged
    // unstable makes every node above it unstable too: when the top-level
    // answer is false, a "stable" reached under the assumption that some
    // node above was stable may be wrong — forget those, they are judged
    // again on their own.
    if (topLevel && !stable) {
      for (const node of judgedStable!) stability.delete(node);
    }
    return stable;
  } finally {
    if (topLevel) judgedStable = null;
  }
}

function hasStablePipe(schema: any): boolean {
  if (!schema.pipe) return true;
  return (schema.pipe as any[]).every((item, index) => {
    if (index === 0) return true;
    if (item.kind === "schema") return isStable(item);
    if (item.kind === "transformation") {
      return IDEMPOTENT_TRANSFORMATIONS.has(item.type);
    }
    return true;
  });
}

function judgeStability(schema: any): boolean {
  if (!hasStablePipe(schema)) return false;
  if (schema.pipe?.[0]?.kind === "schema" && schema.pipe[0] !== schema) {
    if (!isStable(schema.pipe[0])) return false;
  }
  const type: string = schema.type;
  if (LEAF_TYPES.has(type)) return true;
  if (WRAPPER_TYPES.has(type)) return isStable(schema.wrapped);
  if (OBJECT_TYPES.has(type)) {
    return Object.values(schema.entries).every(isStable);
  }
  if (type === "array") return isStable(schema.item);
  if (type === "tuple") return (schema.items as any[]).every(isStable);
  if (type === "record") return isStable(schema.key) && isStable(schema.value);
  if (type === "variant") return (schema.options as any[]).every(isStable);
  if (type === "union") {
    const options = schema.options as any[];
    return options.every(isStable) && optionsAreExclusive(options);
  }
  if (type === "lazy" && schema.getter.length === 0) {
    return isStable(resolveLazy(schema));
  }
  return false;
}

/**
 * Whether no value one option outputs can be accepted by another option —
 * then a re-parse picks the option the first parse picked. A union parse
 * takes the FIRST option that accepts; an object option strips unknown keys,
 * and the stripped value could be accepted by an earlier option that refused
 * the original. Options are exclusive when they are of different kinds
 * (scalar, object, array) and their scalars are typed, or when every object
 * option carries one literal key with values no other option shares.
 */
function optionsAreExclusive(options: any[]): boolean {
  const kinds = options.map(kindOf);
  if (kinds.includes(undefined)) return false;
  const objects = options.filter((_, index) => kinds[index] === "object");
  const arrays = kinds.filter((kind) => kind === "array").length;
  if (arrays > 1) return false;
  return objects.length <= 1 || hasDiscriminatingLiteral(objects);
}

const SCALAR_TYPES = new Set([
  "string",
  "number",
  "bigint",
  "boolean",
  "date",
  "literal",
  "picklist",
  "enum",
  "null",
  "undefined",
  "void",
]);

function kindOf(schema: any): "scalar" | "object" | "array" | undefined {
  if (SCALAR_TYPES.has(schema.type)) return "scalar";
  if (OBJECT_TYPES.has(schema.type)) return "object";
  if (schema.type === "array") return "array";
  if (WRAPPER_TYPES.has(schema.type)) return kindOf(schema.wrapped);
  return undefined;
}

function unwrapObject(schema: any): any {
  return WRAPPER_TYPES.has(schema.type) ? unwrapObject(schema.wrapped) : schema;
}

function literalValues(schema: any): unknown[] | undefined {
  if (schema?.type === "literal") return [schema.literal];
  if (schema?.type === "picklist") return schema.options;
  return undefined;
}

function hasDiscriminatingLiteral(objects: any[]): boolean {
  const entries = objects.map((schema) => unwrapObject(schema).entries);
  for (const key of Object.keys(entries[0])) {
    const seen = new Set<unknown>();
    let discriminates = true;
    for (const objectEntries of entries) {
      const values = literalValues(objectEntries[key]);
      if (!values || values.some((value) => seen.has(value))) {
        discriminates = false;
        break;
      }
      for (const value of values) seen.add(value);
    }
    if (discriminates) return true;
  }
  return false;
}

/** Container types whose own parse adds nothing to their children's. */
const COMPOSING_TYPES = new Set([
  "object",
  "loose_object",
  "strict_object",
  "array",
  "tuple",
  "optional",
  "nullable",
  "nullish",
  "lazy",
]);

/**
 * Whether the value a handler composes for `schema` is already the value
 * `safeParse(schema, value)` would return: a container with no pipe of its
 * own (no validation at its level), no default to fill in, whose children
 * were each parsed by their own `handleSchema` and are stable under a second
 * parse. Unions and variants stay parsed: their parse may pick another option
 * than the one drawn. A record stays parsed: its parse drops keys such as
 * `__proto__`.
 *
 * Parsing a composed node again re-parsed its whole subtree: a document was
 * parsed once per level of nesting, and every parse of a lazy schema rebuilt
 * it through its getter.
 */
const composedIsParsed = new WeakMap<object, boolean>();

function parseIsRedundant(schema: any): boolean {
  let known = composedIsParsed.get(schema);
  if (known === undefined) {
    known =
      COMPOSING_TYPES.has(schema.type) &&
      !schema.pipe &&
      schema.default === undefined &&
      isStable(schema);
    composedIsParsed.set(schema, known);
  }
  return known;
}

/** First issue of a failed parse, path and message, truncated. */
function summarizeIssues(parsed: {
  success: boolean;
  issues?: readonly v.BaseIssue<unknown>[] | undefined;
}): string {
  if (parsed.success || !parsed.issues?.length) return "";
  const issue = parsed.issues[0]!;
  const where = v.getDotPath(issue);
  const text = `${where ? `${where}: ` : ""}${issue.message}`;
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

function handleSchema(
  schema: any,
  faker: Faker,
  context: any,
  options: any,
): any {
  if (!schema) {
    console.error("Schema is undefined!");
    return faker.lorem.word();
  }

  // Keep the original schema for validation (includes all constraints)
  const originalSchema = schema;

  // Handle piped schemas that contain another complete schema (recursively)
  // This happens when you do: v.pipe(existingSchema, v.metadata(...))
  // We need to unwrap nested pipes to find the actual base schema for type detection
  // BUT we need to preserve all pipe constraints from outer schemas
  const allPipeItems: any[] = [];
  while (schema.pipe && Array.isArray(schema.pipe)) {
    const firstItem = schema.pipe[0];
    // If the first item in the pipe is itself a complete schema with its own pipe
    if (
      firstItem &&
      typeof firstItem === "object" &&
      firstItem.pipe &&
      firstItem.type === schema.type
    ) {
      // Collect non-schema pipe items from current level (like metadata)
      const nonSchemaPipes = schema.pipe.slice(1);
      allPipeItems.unshift(...nonSchemaPipes);
      // Use the nested schema as the base for generation
      schema = firstItem;
    } else {
      // No more nested schemas, collect all remaining pipes
      allPipeItems.unshift(...schema.pipe);
      break;
    }
  }

  // If we unwrapped schemas, reconstruct the pipe with all constraints
  if (allPipeItems.length > 0 && schema !== originalSchema) {
    schema = { ...schema, pipe: allPipeItems };
  }

  // Caller-side hook, ranked above fake()/semantics: the CALLER has
  // generation-time knowledge the schema author cannot (e.g. correlated ids).
  // Runs after pipe unwrapping so `schema.pipe` exposes RegExp requirements; SKIP falls through.
  if (options.resolve) {
    const resolved = options.resolve({
      schema,
      path: context?.path ?? "",
      faker,
    });
    if (resolved !== SKIP) {
      // Same validation gate as generated values — silently accepting an
      // invalid injected value is exactly the generate(overrides) flaw this
      // hook must not reproduce.
      const valid = v.safeParse(originalSchema, resolved);
      if (!valid.success) {
        const details = valid.issues.map((issue) => issue.message).join("; ");
        throw new Error(
          `resolve() returned an invalid value at path "${context?.path ?? ""}" (schema type "${schema.type}"): ${details}`,
        );
      }
      return valid.output;
    }
  }

  // First, check if schema has a custom fake generator
  const customGenerator = getFakeGenerator(schema);
  if (customGenerator) {
    try {
      let maxAttempts = options.maxAttempts;
      let result = null;
      while (maxAttempts > 0) {
        result = customGenerator(faker, context);
        if (result === VOID) {
          result = undefined;
        }
        const valid = v.safeParse(originalSchema, result);
        if (valid.success) {
          return valid.output;
        }
        maxAttempts--;
      }
      throw new Error(`Max attempts reached using custom fake generator`);
    } catch {
      // Fall through to the default handlers, silently: printing the
      // rejected value (and the whole error) here flooded consumers' output,
      // and the default handlers either succeed or throw a precise error.
    }
  }

  // Use default handlers
  const handler = schemaHandlers[schema.type as keyof typeof schemaHandlers];
  if (handler) {
    const redundantParse = parseIsRedundant(originalSchema);
    let maxAttempts = options.maxAttempts;
    let result = null;
    while (maxAttempts > 0) {
      result = handler(schema, faker, context, options);
      if (result === VOID) {
        result = undefined;
      }
      if (redundantParse) return result;
      const valid = v.safeParse(originalSchema, result);
      if (valid.success) {
        return valid.output;
      }
      maxAttempts--;
    }
    // No console output: the rejected value can be kilobytes of random
    // characters. The error names the node and the first reason instead.
    const path = typeof context?.path === "string" ? context.path : "";
    const reason = summarizeIssues(v.safeParse(originalSchema, result));
    throw new MockGenerationError(
      `Max attempts reached for schema type: ${schema.type} at "${path}"` +
        ` (${options.maxAttempts} attempts)${reason ? `: ${reason}` : ""}`,
      { path, schemaType: schema.type },
    );
  } else {
    console.warn(`No handler for type: ${schema.type}`);
    return faker.lorem.word();
  }
}

/**
 * Appends Faker's `base` locale, which the language locales do not carry.
 *
 * `system.fileName()` reads `system.mime_type`, and that lives in `base` alone
 * — so a Faker built from `[en]` threw on every `v.file()` and `v.blob()`
 * generation. Faker resolves a locale array in order and falls through to the
 * last entry, which is exactly what `base` is meant for.
 */
function withBaseLocale(
  locale: LocaleDefinition | LocaleDefinition[] | undefined,
): LocaleDefinition[] {
  const chain =
    locale === undefined ? [en] : Array.isArray(locale) ? locale : [locale];
  return chain.includes(base) ? chain : [...chain, base];
}

/**
 * Creates a mock generator from a Valibot schema
 *
 * @param schema - The Valibot schema to use for generation
 * @param options - Configuration options
 * @returns A mock generator
 */
export function createMockGenerator<TSchema extends v.GenericSchema>(
  schema: TSchema,
  options: MockGeneratorOptions = {},
): MockGenerator<TSchema> {
  const resolvedOptions: ResolvedMockGeneratorOptions = {
    // Merge over the locale default: a partial `{ seed }` must not drop the
    // locale (Faker's constructor requires one).
    faker: new Faker({
      ...(options.faker ?? {}),
      locale: withBaseLocale(options.faker?.locale),
    }),
    maxAttempts: Math.max(1, options.maxAttempts ?? 100),
    maxRegexAttempts: Math.max(1, options.maxRegexAttempts ?? 50),
    defaultArrayMaxLength: options.defaultArrayMaxLength ?? 10,
    defaultStringMaxLength: options.defaultStringMaxLength ?? 20,
    maxRecursionDepth: Math.max(0, options.maxRecursionDepth ?? 3),
    semantics:
      options.semantics === false
        ? null
        : { ...DEFAULT_SEMANTICS, ...(options.semantics ?? {}) },
    resolve: options.resolve ?? null,
  };
  // The documented `seed` option — Faker's constructor ignores it; it must be
  // applied explicitly for deterministic output.
  if (options.faker?.seed !== undefined) {
    resolvedOptions.faker.seed(options.faker.seed);
  }

  function generate(
    overrides?: Partial<v.InferOutput<TSchema>>,
  ): v.InferOutput<TSchema> {
    const context = { path: "" };
    const result = handleSchema(
      schema,
      resolvedOptions.faker,
      context,
      resolvedOptions,
    );
    // For object schemas, `overrides` replace the corresponding generated fields.
    // This is the first-class way to inject referential-integrity values
    // (existing ids), fixed enums, or any caller-controlled value — instead of
    // spread-merging the result after the fact.
    if (
      overrides &&
      result !== null &&
      typeof result === "object" &&
      !Array.isArray(result)
    ) {
      return { ...result, ...overrides };
    }
    return result;
  }

  function generateMany(
    count: number,
    overrides?:
      | Partial<v.InferOutput<TSchema>>
      | ((index: number) => Partial<v.InferOutput<TSchema>>),
  ): v.InferOutput<TSchema>[] {
    return Array.from({ length: count }, (_unused, index) =>
      generate(typeof overrides === "function" ? overrides(index) : overrides),
    );
  }

  return {
    generate,
    generateMany,
  };
}
