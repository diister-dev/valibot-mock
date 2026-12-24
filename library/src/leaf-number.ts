/** Numbers, bigints and dates within the bounds of a pipe. */
import type { Faker } from "@faker-js/faker";
import { YEAR } from "./dates.ts";
import {
  type Draw,
  drawFrom,
  fitWindow,
  impossible,
  type Leaf,
  listed,
  oneOf,
  type Pipe,
  readBounds,
  typeOf,
} from "./leaf-pipe.ts";
import { intBetween, pickOne, type Random } from "./random.ts";
import { type PipeItem, setOf } from "./schema.ts";

/** Half of the range drawn from when the schema sets no bound. */
const USUAL = 1000;

/** Furthest instant a Date can hold, on both sides of 1970. */
const LAST_INSTANT = 8.64e15;

/** What a value within its limits passes. */
const LIMITS = setOf(
  "min_value max_value gt_value lt_value to_min_value to_max_value integer " +
    "finite number date any unknown to_string to_boolean",
);

/** Inclusive limits; `undefined`: none on that side. */
export interface Limits<T> {
  min: T | undefined;
  max: T | undefined;
}

/**
 * Folds the bounds of a pipe. `bound` reads a requirement as the first value
 * it lets through going in the direction `sign`, or undefined when it excludes
 * nothing.
 */
function readLimits<T extends number | bigint>(
  items: readonly PipeItem[],
  bound: (value: unknown, sign: 1 | -1, exclusive: boolean) => T | undefined,
): Limits<T> {
  let min: T | undefined;
  let max: T | undefined;
  for (const { type, requirement } of items) {
    const from = type === "gt_value";
    const to = type === "lt_value";
    if (from || type === "min_value" || type === "to_min_value") {
      const value = bound(requirement, 1, from);
      // Written so that NaN, which no value satisfies, is kept.
      if (value !== undefined && !(min !== undefined && value <= min)) {
        min = value;
      }
    } else if (to || type === "max_value" || type === "to_max_value") {
      const value = bound(requirement, -1, to);
      if (value !== undefined && !(max !== undefined && value >= max)) {
        max = value;
      }
    }
  }
  return { min, max };
}

const isInteger = (items: readonly PipeItem[]) =>
  items.some(({ type }) => type === "integer" || type === "safe_integer");

/** The limits that validations of numbers set together. */
export const limitsOf = (items: readonly PipeItem[]): Limits<number> =>
  readLimits(items, numberBound);

/** The limits of a pipe on its input, and whether it accepts a number. */
export function readNumber(pipe: Pipe) {
  const { input } = pipe;
  const limits = limitsOf(input);
  // Judging the usual pipes without running them is several times faster.
  if (!pipe.within(LIMITS)) return { limits, accepts: pipe.accepts };
  const { min = -Infinity, max = Infinity } = limits;
  const isKind = isInteger(input) ? Number.isInteger : Number.isFinite;
  const accepts = (value: unknown) =>
    isKind(value) && (value as number) >= min && (value as number) <= max;
  return { limits, accepts };
}

function conflict({ min, max }: Limits<unknown>): string | undefined {
  if (Number.isNaN(min) || Number.isNaN(max)) return "a bound is not a number";
  if (min === Infinity || max === -Infinity) {
    return "no finite value is within the bounds";
  }
  return min !== undefined && max !== undefined && min! > max!
    ? `the minimum ${String(min)} exceeds the maximum ${String(max)}`
    : undefined;
}

const scratch = new DataView(new ArrayBuffer(8));

/** The double next to `value` in the direction of `sign`. */
function neighbour(value: number, sign: 1 | -1): number {
  if (value === 0) return sign * Number.MIN_VALUE;
  scratch.setFloat64(0, value);
  const away = value > 0 === sign > 0 ? 1n : -1n;
  scratch.setBigInt64(0, scratch.getBigInt64(0) + away);
  return scratch.getFloat64(0);
}

function numberBound(
  requirement: unknown,
  sign: 1 | -1,
  exclusive: boolean,
): number | undefined {
  const value = Number(requirement);
  if (value === -sign * Infinity) return undefined;
  if (!Number.isFinite(value)) return value;
  return exclusive ? neighbour(value, sign) : value;
}

function floatBetween(random: Random, min: number, max: number): number {
  const part = random();
  const span = max - min;
  const value =
    span === Infinity ? min * (1 - part) + max * part : min + part * span;
  // The rounding of either operation can step over the maximum.
  return value > max ? max : value;
}

/** Fewest decimal values worth drawing from. */
const VARIED = 10_000;

/**
 * Draws with as few decimals as leave a choice, and two at least: 440.65, or
 * 0.3712 between 0 and 1. A range too narrow or too far for that gets floats.
 */
function floats(low: number, high: number): Draw<number> {
  let parts = 100;
  while (parts < 1e6 && (high - low) * parts < VARIED) parts *= 10;
  const first = Math.ceil(low * parts);
  const last = Math.floor(high * parts);
  if (last - first < VARIED / 2 || !(last - first < 2 ** 53)) {
    return (random) => floatBetween(random, low, high);
  }
  return (random) => {
    // `+ 0` turns -0 into 0.
    const value = intBetween(random, first, last) / parts + 0;
    return value < low ? low : value > high ? high : value;
  };
}

const INTEGER: PipeItem = { kind: "validation", type: "integer" };
export const atLeast = (requirement: number): PipeItem => ({
  kind: "validation",
  type: "min_value",
  requirement,
});

/**
 * What to ask of a number that is written as a text, ever more of it: that a
 * `digits()` accepts it, then that it has the length the `text` is to have,
 * unless it is to be `isPadded` with zeros.
 */
export function hintsFor(
  type: string,
  text: readonly PipeItem[],
  isPadded = false,
): (readonly PipeItem[])[] {
  if (type === "string") return [text];
  if (type === "date" || type === "boolean") return [[]];
  const { min, max } = readBounds(text, ["length"]);
  const natural = [atLeast(isPadded || min < 2 ? 0 : 10 ** (min - 1))];
  // A number of so many digits lies between two powers of ten.
  if (max < 16) {
    const requirement = 10 ** max - 1;
    natural.push({ kind: "validation", type: "max_value", requirement });
  }
  return type === "bigint"
    ? [[], natural]
    : [[], [INTEGER], [INTEGER, ...natural]];
}

/** Bounds that mean the same to a number, a bigint and an instant. */
export const ORDERS = setOf("min_value max_value gt_value lt_value");

/**
 * What the input can be drawn from, with hints on what it has to be for what
 * it is converted into to suit: the whole pipe still has to accept the value.
 */
function hintedInputs(
  { inputs, change, rest }: Pipe,
  from: string,
): (readonly PipeItem[])[] {
  let hints: (readonly PipeItem[])[] = [[]];
  const type = change && typeOf(change);
  if (type === "to_string") hints = hintsFor(from, rest);
  else if (type && ["to_number", "to_bigint", "to_date"].includes(type)) {
    const later = rest.filter((item) => ORDERS.has(item.type));
    // Only an integer converts to a bigint.
    hints = [type === "to_bigint" ? [INTEGER, ...later] : later, []];
  }
  return inputs.flatMap((input) => hints.map((hint) => [...input, ...hint]));
}

export function numberLeaf(pipe: Pipe): Leaf<number> {
  const values = listed(pipe.input);
  if (values) {
    return oneOf(
      values.filter((value) => typeof value === "number"),
      pipe,
    );
  }
  const ways = hintedInputs(pipe, "number").map((items) => () => {
    return numberWay(items);
  });
  return drawFrom(ways, pipe, "number", { met: LIMITS });
}

/** The steps that a value has to be a multiple of. */
const stepsOf = (items: readonly PipeItem[]) =>
  items
    .filter(({ type }) => type === "multiple_of")
    .map(({ requirement }) => requirement);

function numberWay(items: readonly PipeItem[]): Draw<number> | string {
  const { min, max } = readLimits(items, numberBound);
  const reason = conflict({ min, max });
  if (reason) return reason;
  const steps = stepsOf(items).map((step) => Math.abs(Number(step)));
  if (steps.some((step) => !(step > 0 && step < Infinity))) {
    return "no number is a multiple of 0";
  }
  if (isInteger(items)) steps.push(1);
  // Multiples of the largest step often are multiples of the others.
  const step = Math.max(0, ...steps);
  const usual = Math.max(USUAL, 10 * step);
  const [low, high] = fitWindow(-usual, usual, min, max);
  if (step === 0) return floats(low, high);
  if (!Number.isInteger(step * 2 ** 20)) {
    const values = exactMultiples(step, low, high);
    return values.length > 0
      ? (random) => pickOne(random, values)
      : `no exact multiple of ${step} lies between ${low} and ${high}`;
  }
  let first = Math.ceil(low / step);
  let last = Math.floor(high / step);
  // Within the integers that doubles count exactly, unless all lie beyond.
  const exact = Math.floor(Number.MAX_SAFE_INTEGER / Math.max(1, step));
  if (first < exact && last > -exact) {
    first = Math.max(first, -exact);
    last = Math.min(last, exact);
  }
  if (first > last) {
    const wanted = step === 1 ? "integer" : `multiple of ${step}`;
    return `no ${wanted} lies between ${low} and ${high}`;
  }
  // `+ 0` turns -0 into 0.
  return (random) => intBetween(random, first, last) * step + 0;
}

/** Largest odd factor of the exact multiples of a step. */
const FACTORS = 999;

/**
 * The multiples of `step` that pass `value % step === 0`. For a step such as
 * 0.1, which no double equals, a multiple only passes when its product is
 * exact: that leaves a small factor times a power of two, and zero.
 */
function exactMultiples(step: number, low: number, high: number): number[] {
  const values = [0];
  const furthest = Math.max(-low, high);
  for (let odd = 1; odd <= FACTORS; odd += 2) {
    if ((odd * step) % step !== 0) continue;
    for (let value = odd * step; value <= furthest; value *= 2) {
      values.push(value, -value);
    }
  }
  return values.filter((value) => value >= low && value <= high);
}

function bigintBound(
  requirement: unknown,
  sign: 1 | -1,
  exclusive: boolean,
): bigint | undefined {
  if (typeof requirement === "bigint") {
    return exclusive ? requirement + BigInt(sign) : requirement;
  }
  const value = Number(requirement);
  if (!Number.isFinite(value)) return undefined;
  const whole = sign > 0 ? Math.ceil(value) : Math.floor(value);
  return BigInt(whole) + (exclusive && whole === value ? BigInt(sign) : 0n);
}

export function bigintLeaf(pipe: Pipe): Leaf<bigint> {
  const values = listed(pipe.input);
  if (values) {
    return oneOf(
      values.filter((value) => typeof value === "bigint"),
      pipe,
    );
  }
  const ways = hintedInputs(pipe, "bigint").map((items) => () => {
    return bigintWay(items);
  });
  return drawFrom(ways, pipe, "bigint");
}

function bigintWay(items: readonly PipeItem[]): Draw<bigint> | string {
  const { min, max } = readLimits(items, bigintBound);
  const reason = conflict({ min, max });
  if (reason) return reason;
  let step = 1n;
  for (const requirement of stepsOf(items)) {
    if (typeof requirement !== "bigint" || requirement === 0n) {
      return `no bigint is a multiple of ${String(requirement)}`;
    }
    const size = requirement < 0n ? -requirement : requirement;
    if (size > step) step = size;
  }
  const usual = step > 100n ? 10n * step : BigInt(USUAL);
  // As `fitWindow` has it for numbers.
  const low = min ?? (max !== undefined && max < 0n ? max - usual : -usual);
  const high = max ?? (low > -usual ? low + usual : usual);
  // Division truncates towards zero.
  const first = low / step + (low > 0n && low % step !== 0n ? 1n : 0n);
  const last = high / step - (high < 0n && high % step !== 0n ? 1n : 0n);
  if (first > last) {
    return `no multiple of ${step} lies between ${low} and ${high}`;
  }
  const width = last - first + 1n;
  return (random) => (first + bigintBelow(random, width)) * step;
}

/** A bigint of [0, width), of any width. */
function bigintBelow(random: Random, width: bigint): bigint {
  if (width <= 9007199254740992n) {
    return BigInt(Math.floor(random() * Number(width)));
  }
  // 64 bits more than needed make the bias of the remainder negligible.
  let value = 0n;
  for (let limit = width << 64n; limit > 0n; limit >>= 32n) {
    value = (value << 32n) | BigInt(Math.floor(random() * 4294967296));
  }
  return value % width;
}

/** The instant dates are drawn around: the current time unless set. */
export function referenceTime(faker: Faker): number {
  return faker.defaultRefDate().getTime();
}

/**
 * The end of a usual range of values, `span` wide, that is closest to `now`
 * while the whole range lies between `first` and `last`.
 */
export function latest(
  now: number,
  span: number,
  first: number,
  last: number,
): number {
  return Math.min(last, Math.max(first + span, now));
}

/** {@link referenceTime}, with a year before it that a Date can hold. */
export function latestInstant(faker: Faker): number {
  return latest(referenceTime(faker), YEAR, -LAST_INSTANT, LAST_INSTANT);
}

const instantBound = (
  requirement: unknown,
  sign: 1 | -1,
  exclusive: boolean,
): number | undefined => {
  const value = Number(requirement);
  if (value === -sign * Infinity) return undefined;
  const whole = sign > 0 ? Math.ceil(value) : Math.floor(value);
  return exclusive && whole === value ? whole + sign : whole;
};

export function dateLeaf(pipe: Pipe): Leaf<Date> {
  const values = listed(pipe.input);
  if (values) {
    const times = values
      .map(Number)
      .filter((time) => Math.abs(time) <= LAST_INSTANT);
    const accepted = times.filter((time) => pipe.accepts(new Date(time)));
    if (accepted.length === 0) {
      return impossible("no allowed value satisfies the pipe");
    }
    // A Date is mutable: each value gets its own.
    return {
      proven: pipe.known,
      draw: (random) =>
        new Date(accepted[Math.floor(random() * accepted.length)]!),
    };
  }
  const ways = hintedInputs(pipe, "date").map((items) => () => dateWay(items));
  return drawFrom(ways, pipe, "date", { met: LIMITS });
}

function dateWay(items: readonly PipeItem[]): Draw<Date> | string {
  const { min, max } = readLimits(items, instantBound);
  const reason = conflict({
    min: Math.max(min ?? -LAST_INSTANT, -LAST_INSTANT),
    max: Math.min(max ?? LAST_INSTANT, LAST_INSTANT),
  });
  if (reason) return reason;
  return (random, faker) => {
    const now = latestInstant(faker);
    const [low, high] = fitWindow(now - YEAR, now, min, max);
    return new Date(
      intBetween(
        random,
        Math.max(low, -LAST_INSTANT),
        Math.min(high, LAST_INSTANT),
      ),
    );
  };
}
