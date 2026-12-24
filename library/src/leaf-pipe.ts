/**
 * What the pipe of a scalar schema demands of its input, and the drawing of
 * values that meet it.
 */
import type { Faker } from "@faker-js/faker";
import type { Limits } from "./leaf-number.ts";
import type { Random } from "./random.ts";
import type { PipeItem } from "./schema.ts";
import type { SemanticKind } from "./semantic-ranges.ts";

/** A schema node, read for the fields its type defines. */
export interface LeafSchema {
  type: string;
  [key: string]: unknown;
}

export interface LeafDefaults {
  /** Longest string drawn when no constraint asks for more. */
  defaultStringMaxLength: number;
  /** Draws of one string before giving up. */
  maxRegexAttempts: number;
  /**
   * How to draw an input of a schema that is not a scalar, for a scalar that
   * is parsed into one: `pipe(string(), parseJson(), object({…}))`.
   */
  compileNested(schema: LeafSchema): (faker: Faker, path: string) => unknown;
}

/** Draws one value; `null` when this draw missed the constraints. */
export type Draw<T> = (random: Random, faker: Faker, path: string) => T | null;

/** How to draw the values of one node. */
export interface Leaf<T = unknown> {
  draw: Draw<T>;
  /** Every item of the pipe is accounted for in what `draw` returns. */
  proven: boolean;
  /** Nothing can be drawn: why. */
  impossible?: string;
  /** Few of the values drawn while compiling met the constraints. */
  doubtful?: boolean;
  /**
   * What the name of the field may tell the value of, and whether the pipe
   * takes that one. Not set when the schema lists its values.
   */
  kind?: SemanticKind;
  accepts?: (value: unknown) => boolean;
  /** Bounds of a number, for one to be drawn within them. */
  limits?: Limits<number>;
}

/** A way to draw values, tried before the ones that follow it. */
export interface Tier<T> {
  draw: Draw<T>;
  /** Every value meets every constraint: it is returned unchecked. */
  certain?: boolean;
  /** May return null, whatever it says of the values it does return. */
  misses?: boolean;
  /** Draws before the next way is tried, all of the allowance by default. */
  attempts?: number;
  /** Needs a real faker, so it cannot be rehearsed when compiling. */
  live?: boolean;
  /**
   * The constraints are known to have values and most draws to be one: the ways
   * that follow are only prepared once every attempt at this one has missed.
   */
  sufficient?: boolean;
}

/** Prepares a way to draw, or tells why there is none. */
export type Way<T> = () => Tier<T> | string;

/** Why a value cannot be drawn; the path is added where it is known. */
export class LeafFailure extends Error {
  readonly pattern: string | undefined;

  constructor(reason: string, pattern?: string) {
    super(reason);
    this.pattern = pattern;
  }
}

/** Validations of scalars whose verdict depends on the value alone. */
const VALIDATIONS = new Set(
  (
    "base64 bic bytes credit_card cuid2 decimal digits domain email emoji " +
    "empty ends_with excludes finite graphemes gt_value hash hex_color " +
    "hexadecimal imei includes integer ip ipv4 ipv6 isbn iso_date " +
    "iso_date_time iso_date_time_second iso_time iso_time_second " +
    "iso_timestamp iso_week isrc jws_compact length lt_value mac mac48 mac64 " +
    "max_bytes max_graphemes max_length max_size max_value max_words " +
    "mime_type min_bytes min_graphemes min_length min_size min_value " +
    "min_words multiple_of nanoid non_empty not_bytes not_graphemes " +
    "not_length not_size not_value not_values not_words octal regex " +
    "rfc_email safe_integer size slug starts_with ulid url uuid value values " +
    "words"
  ).split(" "),
);

/** Schemas that accept or refuse a value and return it unchanged. */
const SCALARS = new Set(
  (
    "any bigint blob boolean date enum file function instance literal nan " +
    "null number picklist promise string symbol undefined unknown void"
  ).split(" "),
);

/** Transformations that return the value they are given. */
const IDENTITIES = new Set(["brand", "flavor", "readonly", "args", "returns"]);

/**
 * Transformations with values they leave alone: drawing one of those, what
 * comes later in the pipe still constrains the input.
 */
const FOLDS = new Set(
  (
    "trim trim_start trim_end to_lower_case to_upper_case normalize " +
    "to_camel_case to_kebab_case to_snake_case to_pascal_case to_min_value " +
    "to_max_value"
  ).split(" "),
);

/** Transformations into another type whose result can be computed here. */
const CONVERSIONS = new Set(
  (
    "to_number to_bigint to_date to_boolean to_string parse_boolean " +
    "parse_json stringify_json"
  ).split(" "),
);

export type Role =
  /** Constrains the value or says nothing about it. */
  | "constraint"
  /** Returns the value or a normal form of it. */
  | "fold"
  /** Returns another value, computable here. */
  | "conversion"
  /** Constrains the value in a way only the parse can tell. */
  | "unknown"
  /** Returns nobody knows what. */
  | "opaque";

/** Conversions written as `transform(Number)`, by the function they apply. */
const OPERATIONS = new Map<unknown, string>([
  [Number, "to_number"],
  [Number.parseFloat, "to_number"],
  [Number.parseInt, "to_number"],
  [BigInt, "to_bigint"],
  [Boolean, "to_boolean"],
  [String, "to_string"],
  [JSON.parse, "parse_json"],
]);

/** The type of `item`, seeing through `transform(Number)` and the like. */
export function typeOf(item: PipeItem): string {
  if (item.type !== "transform") return item.type;
  return OPERATIONS.get(item["operation"]) ?? item.type;
}

export function roleOf(item: PipeItem): Role {
  const type = typeOf(item);
  switch (item.kind) {
    case "metadata":
      return "constraint";
    case "validation":
      return VALIDATIONS.has(type) && !isStateful(item)
        ? "constraint"
        : "unknown";
    case "schema":
      if (type === "custom") return "unknown";
      return SCALARS.has(type) ? "constraint" : "opaque";
    case "transformation":
      if (IDENTITIES.has(type)) return "constraint";
      if (FOLDS.has(type)) return "fold";
      // A reviver, a replacer: the caller's code decides.
      if (CONVERSIONS.has(type))
        return hasHooks(item) ? "opaque" : "conversion";
      return type === "guard" ? "unknown" : "opaque";
    default:
      return "opaque";
  }
}

/** A global or sticky regex answers differently from one call to the next. */
function isStateful({ requirement }: PipeItem): boolean {
  return (
    requirement instanceof RegExp && (requirement.global || requirement.sticky)
  );
}

function hasHooks(item: PipeItem): boolean {
  const config = item["config"] as
    | { reviver?: unknown; replacer?: unknown }
    | undefined;
  return config?.reviver !== undefined || config?.replacer !== undefined;
}

export interface Pipe {
  items: readonly PipeItem[];
  /** Items that constrain the input: all those before {@link change}. */
  input: readonly PipeItem[];
  /** Items before the first fold, which constrain the input whatever it is. */
  strict: readonly PipeItem[];
  /** The first item that makes something else of the value. */
  change: PipeItem | undefined;
  /** Items after {@link change}. */
  rest: readonly PipeItem[];
  /** Whether `accepts` speaks for the whole pipe. */
  known: boolean;
  /** Whether the value passes every item whose verdict can be told here. */
  accepts(value: unknown): boolean;
  /** Whether `accepts` looks at nothing but items of these types. */
  within(types: ReadonlySet<string>): boolean;
}

interface Dataset {
  typed: boolean;
  value: unknown;
  issues?: unknown;
}

type Run = (dataset: Dataset, config: object) => Dataset;

const NO_CONFIG = {};

/**
 * Items are judged by running them, as a parse does: their behaviour is
 * valibot's by definition. Only valibot's own code runs, never a function
 * found in the schema.
 */
export function readPipe(items: readonly PipeItem[]): Pipe {
  let known = true;
  let change = -1;
  let fold = -1;
  const judges: { "~run": Run }[] = [];
  const judged: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const role = roleOf(item);
    if (role === "conversion" && change < 0) change = i;
    if (role === "fold" && fold < 0) fold = i;
    if (role === "opaque") {
      known = false;
      if (change < 0) change = i;
      break;
    }
    if (role === "unknown") known = false;
    else if (typeof item["~run"] === "function") {
      if (!IDENTITIES.has(item.type)) {
        judges.push(item as unknown as { "~run": Run });
        // The same type asks something else of what a conversion returned.
        judged.push(
          change < 0 || change === i
            ? typeOf(item)
            : `converted ${typeOf(item)}`,
        );
      }
    } else if (item.kind !== "metadata") known = false;
  }
  const end = change < 0 ? items.length : change;
  return {
    items,
    input: items.slice(0, end),
    strict: items.slice(0, fold < 0 ? end : Math.min(fold, end)),
    change: items[end],
    rest: items.slice(end + 1),
    known,
    accepts(value) {
      let dataset: Dataset = { typed: true, value };
      for (let i = 0; i < judges.length; i++) {
        dataset = judges[i]!["~run"](dataset, NO_CONFIG);
        if (dataset.issues) return false;
      }
      return true;
    },
    within: (types) => judged.every((type) => types.has(type)),
  };
}

/**
 * Plans the input as a value every fold leaves alone, so that what follows
 * them applies to it, or failing that from what comes before them. In the
 * second case nothing is `certain`: the whole pipe has to accept the value.
 */
export function planInput<T>(
  pipe: Pipe,
  plan: (items: readonly PipeItem[], certain: boolean) => Leaf<T>,
): Leaf<T> {
  const leaf = plan(pipe.input, true);
  if (leaf.impossible === undefined && !leaf.doubtful) return leaf;
  if (pipe.strict.length === pipe.input.length) return leaf;
  const strict = plan(pipe.strict, false);
  const better = strict.impossible === undefined && !strict.doubtful;
  return better || leaf.impossible !== undefined ? strict : leaf;
}

/** The values a closed list among the items leaves, or null without one. */
export function listed(items: readonly PipeItem[]): unknown[] | null {
  for (const item of items) {
    const { kind, type, requirement } = item;
    if (kind === "schema") {
      if (type === "literal") return [item["literal"]];
      if (type === "picklist" || type === "enum") {
        return [...(item["options"] as unknown[])];
      }
    } else if (kind === "validation") {
      if (type === "value") return [requirement];
      if (type === "values") return [...(requirement as unknown[])];
    }
  }
  return null;
}

export interface Bounds {
  min: number;
  /** `Infinity`: none. */
  max: number;
  /** Values in between that are ruled out. */
  not: readonly number[];
}

/** What each counting action says of its noun: the bounds it sets. */
const COUNTS = new Map<string, { noun: string; sets: string }>();
for (const noun of [
  "length",
  "bytes",
  "graphemes",
  "words",
  "size",
  "entries",
]) {
  COUNTS.set(noun, { noun, sets: "min max" });
  for (const sets of ["min", "max", "not"]) {
    COUNTS.set(`${sets}_${noun}`, { noun, sets });
  }
}
COUNTS.set("non_empty", { noun: "length", sets: "min" });
COUNTS.set("empty", { noun: "length", sets: "max" });

/** The count set by the actions that have no requirement. */
const IMPLIED: Readonly<Record<string, number>> = { non_empty: 1, empty: 0 };

/**
 * The bounds that `length`, `min_length`, `max_length`, `not_length` and the
 * same actions for each other of the `nouns` set together, in whole units.
 */
export function readBounds(
  items: readonly PipeItem[],
  nouns: readonly string[],
): Bounds {
  let min = 0;
  let max = Infinity;
  const not: number[] = [];
  for (const { type, requirement } of items) {
    const count = COUNTS.get(type);
    if (count === undefined || !nouns.includes(count.noun)) continue;
    const { sets } = count;
    const value = IMPLIED[type] ?? Number(requirement);
    if (sets === "not") {
      // Nothing has an infinite size: ruling it out says nothing.
      if (Number.isFinite(value)) not.push(value);
      continue;
    }
    if (sets !== "max" && value > min) min = Math.ceil(value);
    if (sets !== "min" && value < max) max = Math.floor(value);
  }
  if (not.length === 0) return { min, max, not };
  while (not.includes(min) && min <= max) min++;
  while (not.includes(max) && min <= max) max--;
  return { min, max, not: not.filter((value) => value > min && value < max) };
}

/** Explains bounds no value fits, or returns undefined. */
export function contradiction(
  { min, max }: { min: number; max: number },
  noun: string,
): string | undefined {
  if (min === Infinity) return `the minimum ${noun} is ${min}`;
  if (max < 0) return `the maximum ${noun} is ${max}`;
  if (min > max) return `the minimum ${noun} ${min} exceeds the maximum ${max}`;
  return undefined;
}

/**
 * The window to draw from: `[low, high]` when the user set no bound, all
 * that lies between two bounds, and with a single one a window of the usual
 * magnitude moved to fit it, never squeezed against it.
 */
export function fitWindow(
  low: number,
  high: number,
  min: number | undefined,
  max: number | undefined,
): [low: number, high: number] {
  if (min !== undefined && max !== undefined) return [min, max];
  const half = (high - low) / 2;
  if (min !== undefined && min > low) return [min, Math.max(high, min + half)];
  if (max !== undefined && max < high) return [Math.min(low, max - half), max];
  return [low, high];
}

export function impossible(reason: string, pattern?: string): Leaf<never> {
  return {
    impossible: reason,
    // Nothing is ever drawn, so nothing needs validating.
    proven: true,
    draw() {
      throw new LeafFailure(reason, pattern);
    },
  };
}

/** Values of a closed list, those the pipe refuses left out. */
export function oneOf<T>(
  values: readonly T[],
  pipe: Pipe,
  none = "it has no option",
): Leaf<T> {
  const accepted = values.filter(pipe.accepts);
  const { length } = accepted;
  if (length === 0) {
    return impossible(
      values.length === 0 ? none : "no allowed value satisfies the pipe",
    );
  }
  const only = accepted[0]!;
  return {
    proven: pipe.known,
    draw:
      length === 1
        ? () => only
        : (random) => accepted[Math.floor(random() * length)]!,
  };
}

/** Stands in for faker while compiling, when dates need a reference. */
const REHEARSAL_FAKER = {
  defaultRefDate: () => new Date(1735689600000),
} as unknown as Faker;

/** A fixed sequence, so that a plan does not depend on when it is made. */
function rehearsalRandom(): Random {
  let state = 0x2545f491;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return ((state ^ (state >>> 16)) >>> 0) / 4294967296;
  };
}

const REHEARSALS = 32;
/** Accepted rehearsals that make a way good enough to do without others. */
const ENOUGH = 8;

/** How many of a few draws, always the same, are accepted, up to enough. */
function rehearse<T>(
  draw: Draw<T>,
  accepts: (value: unknown) => boolean,
): number {
  const random = rehearsalRandom();
  let hits = 0;
  try {
    for (let i = 0; i < REHEARSALS && hits < ENOUGH; i++) {
      const value = draw(random, REHEARSAL_FAKER, "");
      if (value !== null && accepts(value)) hits++;
    }
  } catch (error) {
    // A draw resting on another one that finds nothing.
    if (!(error instanceof LeafFailure)) throw error;
  }
  return hits;
}

/**
 * Draws from the first way that yields an accepted value. Ways are prepared in
 * order until one does well in rehearsal; those that never do are dropped,
 * unless there is no other.
 */
export function drawFrom<T>(
  ways: readonly Way<T>[],
  pipe: Pipe,
  attempts: number,
  subject: string,
  pattern?: string,
): Leaf<T> {
  const { accepts, known: proven } = pipe;
  const rehearsed: { tier: Tier<T>; hits: number }[] = [];
  let reason: string | undefined;
  for (let i = 0; i < ways.length; i++) {
    const tier = ways[i]!();
    if (typeof tier === "string") {
      // The ways go from the narrowest to the most general one.
      reason = tier;
      continue;
    }
    const sure = tier.certain && !tier.misses;
    if (sure && rehearsed.length === 0) return { proven, draw: tier.draw };
    const hits = tier.live || sure ? ENOUGH : rehearse(tier.draw, accepts);
    rehearsed.push({ tier, hits });
    if (tier.sufficient) {
      const others = ways.slice(i + 1);
      let rest: Leaf<T> | undefined;
      const draw: Draw<T> = (random, faker, path) => {
        rest ??= drawFrom(others, pipe, attempts, subject, pattern);
        return rest.draw(random, faker, path);
      };
      rehearsed.push({
        tier: { draw, certain: true, attempts: 1 },
        hits: ENOUGH,
      });
      break;
    }
    if (!tier.live && hits === ENOUGH) break;
  }
  if (rehearsed.length === 0) {
    return impossible(reason ?? `no ${subject} fits`, pattern);
  }
  const doubtful = rehearsed.every(({ hits }) => hits < ENOUGH);
  const hopeless = rehearsed.every(({ hits }) => hits === 0);
  const tiers = rehearsed
    .filter(({ hits }) => hits > 0 || hopeless)
    .map(({ tier }) => ({
      draw: tier.draw,
      certain: tier.certain === true,
      attempts: Math.min(attempts, tier.attempts ?? attempts),
    }));
  return {
    proven,
    ...(doubtful ? { doubtful } : {}),
    draw(random, faker, path) {
      for (let i = 0; i < tiers.length; i++) {
        const tier = tiers[i]!;
        for (let attempt = 0; attempt < tier.attempts; attempt++) {
          const value = tier.draw(random, faker, path);
          if (value !== null && (tier.certain || accepts(value))) return value;
        }
      }
      throw new LeafFailure(
        `no ${subject} satisfying the constraints was found in ${attempts} attempts;` +
          " give the field a fake() or a resolve() hook",
        pattern,
      );
    },
  };
}
