/** Numbers, bigints and dates within the bounds of a pipe. */
import type { Faker } from "@faker-js/faker";
import {
  type Draw,
  drawFrom,
  fitWindow,
  impossible,
  type Leaf,
  listed,
  oneOf,
  type Pipe,
  planInput,
  readBounds,
  typeOf,
} from "./leaf-pipe.ts";
import { intBetween, type Random } from "./random.ts";
import type { PipeItem } from "./schema.ts";

/** Draws of one value before giving up, when draws have to be checked. */
const ATTEMPTS = 100;
/** Closed ranges up to this size are listed, so that exclusions cost nothing. */
const LISTED = 512;
/** Half of the range drawn from when the schema sets no bound. */
const USUAL = 1000;

export const YEAR = 365 * 86_400_000;
/** Furthest instant a Date can hold, on both sides of 1970. */
const LAST_INSTANT = 8.64e15;

/** What a value drawn within its limits passes without being checked. */
const LIMITS = new Set(
  (
    "min_value max_value gt_value lt_value to_min_value to_max_value integer " +
    "safe_integer finite number date bigint any unknown to_string to_boolean"
  ).split(" "),
);

const BIGINT_LIMITS = new Set([...LIMITS, "multiple_of"]);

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

/** The limits of a pipe on its input, and whether it accepts a number. */
export function readNumber(pipe: Pipe) {
  const { input } = pipe;
  const limits = readLimits(input, numberBound);
  // Judging the usual pipes without running them is several times faster.
  if (!pipe.within(LIMITS)) return { limits, accepts: pipe.accepts };
  const { min = -Infinity, max = Infinity } = limits;
  const isWhole = input.some(({ type }) => /integer$/.test(type));
  const accepts = (value: unknown) =>
    (isWhole ? Number.isSafeInteger(value) : Number.isFinite(value)) &&
    (value as number) >= min &&
    (value as number) <= max;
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

const isMultiple = (item: PipeItem) => item.type === "multiple_of";

/** Whether the pipe rules out values a range cannot leave out by itself. */
const hasHoles = (items: readonly PipeItem[]) =>
  items.some(({ type }) => type === "not_value" || type === "not_values");

export function numberLeaf(pipe: Pipe): Leaf<number> {
  const values = listed(pipe.input);
  if (values) {
    return oneOf(
      values.filter((value) => typeof value === "number"),
      pipe,
    );
  }
  return readable(pipe, [INTEGER, NATURAL], (hinted) =>
    planInput(hinted, (items, certain) => planNumber(items, certain, pipe)),
  );
}

const INTEGER: PipeItem = { kind: "validation", type: "integer" };
const NATURAL: PipeItem = {
  kind: "validation",
  type: "min_value",
  requirement: 0,
};

/**
 * Plans the input, adding `hints` one after the other for as long as what it
 * is written as does not suit: `pipe(number(), toString(), digits())`.
 */
function readable<T>(
  pipe: Pipe,
  hints: readonly PipeItem[],
  plan: (hinted: Pipe) => Leaf<T>,
): Leaf<T> {
  let hinted = withLaterBounds(pipe);
  const usual = plan(hinted);
  if (!pipe.change || typeOf(pipe.change) !== "to_string") return usual;
  const { min, max } = readBounds(pipe.rest, ["length"]);
  const digits: PipeItem[] = [];
  // A number of so many digits lies between two powers of ten.
  if (min > 1 && min < 16) {
    digits.push({ ...NATURAL, requirement: 10 ** (min - 1) });
  }
  if (max < 16) {
    digits.push({ ...NATURAL, type: "max_value", requirement: 10 ** max - 1 });
  }
  let leaf = usual;
  for (const hint of [...hints.map((one) => [one]), digits]) {
    if (leaf.impossible === undefined && !leaf.doubtful) return leaf;
    hinted = { ...hinted, input: [...hinted.input, ...hint] };
    leaf = plan(hinted);
  }
  return leaf.impossible === undefined && !leaf.doubtful ? leaf : usual;
}

/** Bounds that mean the same to a number, a bigint and an instant. */
const ORDERS = new Set(["min_value", "max_value", "gt_value", "lt_value"]);

/**
 * Has the input within the bounds set on what it is converted into, as one more
 * thing to try: the whole pipe still has to accept the value.
 */
function withLaterBounds(pipe: Pipe): Pipe {
  const { change, rest, input } = pipe;
  const type = change && typeOf(change);
  if (type !== "to_number" && type !== "to_bigint" && type !== "to_date") {
    return pipe;
  }
  const hints = rest.filter((item) => ORDERS.has(item.type));
  // Only an integer converts to a bigint.
  if (type === "to_bigint") hints.push(INTEGER);
  return hints.length === 0 ? pipe : { ...pipe, input: [...input, ...hints] };
}

function planNumber(
  items: readonly PipeItem[],
  certain: boolean,
  pipe: Pipe,
): Leaf<number> {
  const limits = readLimits(items, numberBound);
  const safe = items.some(({ type }) => type === "safe_integer");
  if (safe) {
    limits.min = Math.max(limits.min ?? -Infinity, Number.MIN_SAFE_INTEGER);
    limits.max = Math.min(limits.max ?? Infinity, Number.MAX_SAFE_INTEGER);
  }
  const reason = conflict(limits);
  if (reason) return impossible(reason);

  const integer = safe || items.some(({ type }) => type === "integer");
  const steps = items
    .filter(isMultiple)
    .map(({ requirement }) => Math.abs(Number(requirement)));
  if (steps.some((step) => !(step > 0 && step < Infinity))) {
    return impossible("no number is a multiple of 0");
  }
  if (integer) steps.push(1);
  const checked = !certain || !pipe.within(LIMITS);
  const finish = (draw: Draw<number>): Leaf<number> =>
    checked
      ? drawFrom([() => ({ draw })], pipe, ATTEMPTS, "number")
      : { proven: pipe.known, draw };

  const largest = Math.max(0, ...steps);
  const common = commonMultiple(steps);
  // The least absolute value the bounds allow, past which doubles are sparse.
  const nearest = Math.max(limits.min ?? 0, -(limits.max ?? 0), 0);
  const usual = Math.max(
    USUAL,
    steps.length === 0 ? 0 : 10 * exactStep(common ?? largest, nearest),
  );
  const [low, high] = fitWindow(-usual, usual, limits.min, limits.max);
  if (steps.length === 0) {
    return finish(floats(low, high));
  }
  const furthest = Math.max(-low, high);
  if (
    common === null ||
    (largestFactor(common) < LISTED && exactStep(common, furthest) !== common)
  ) {
    return oneOf(
      exactMultiples(largest, low, high),
      pipe,
      `no exact multiple of ${largest} lies between ${low} and ${high}`,
    );
  }
  let step = exactStep(common, furthest);
  // The bounds may lie on both sides of a change of precision.
  const between = Math.ceil(low / step) > Math.floor(high / step);
  if (between) step = exactStep(common, nearest);
  const first = Math.ceil(low / step);
  const last = Math.floor(high / step);
  if (first > last) {
    return impossible(
      `no ${integer ? "integer" : "multiple"} lies between ${low} and ${high}`,
    );
  }
  if (last - first < LISTED && (between || hasHoles(items))) {
    const values = Array.from(
      { length: last - first + 1 },
      (_, i) => (first + i) * step,
    );
    return oneOf(values, pipe);
  }
  // `+ 0` turns -0 into 0.
  return finish((random) => intBetween(random, first, last) * step + 0);
}

/**
 * The smallest doubling of `step` whose multiples are all exact as far as
 * `furthest`: doubles grow further apart, and between two of those that are
 * 128 apart only some are multiples of 3.
 */
function exactStep(step: number, furthest: number): number {
  const factor = largestFactor(step);
  let exact = step;
  while (factor * exact < furthest) exact *= 2;
  return exact;
}

/** The largest odd factor by which `step` multiplies without rounding. */
function largestFactor(step: number): number {
  let odd = step;
  while (!Number.isInteger(odd)) odd *= 2;
  while (odd % 2 === 0) odd /= 2;
  return Math.floor(2 ** 53 / odd);
}

/** The least common multiple, or null when no double holds it exactly. */
function commonMultiple(steps: readonly number[]): number | null {
  let scale = 1;
  while (steps.some((step) => !Number.isInteger(step * scale))) {
    scale *= 2;
    if (scale > 2 ** 40) return steps.length === 1 ? steps[0]! : null;
  }
  let common = 1n;
  for (const step of steps) common = leastCommon(common, BigInt(step * scale));
  if (steps.length === 1) return steps[0]!;
  return common > 2n ** 53n ? null : Number(common) / scale;
}

function leastCommon(a: bigint, b: bigint): bigint {
  let [x, y] = [a, b];
  while (y > 0n) [x, y] = [y, x % y];
  return (a / x) * b;
}

/**
 * The multiples of `step` that pass `value % step === 0`. For a step such as
 * 0.1, which no double equals, a multiple only passes when its product is
 * exact: that leaves a small factor times a power of two, and zero.
 */
function exactMultiples(step: number, low: number, high: number): number[] {
  const values: number[] = [];
  const add = (value: number) => {
    if (value >= low && value <= high) values.push(value);
  };
  add(0);
  const furthest = Math.max(-low, high);
  const factors = Math.min(largestFactor(step), 99);
  for (let odd = 1; odd <= factors; odd += 2) {
    for (let value = odd * step; value <= furthest; value *= 2) {
      add(value);
      add(-value);
    }
  }
  return values;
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
  return readable(pipe, [NATURAL], (hinted) =>
    planInput(hinted, (items, certain) => planBigint(items, certain, pipe)),
  );
}

function planBigint(
  items: readonly PipeItem[],
  certain: boolean,
  pipe: Pipe,
): Leaf<bigint> {
  const limits = readLimits(items, bigintBound);
  const reason = conflict(limits);
  if (reason) return impossible(reason);
  let step = 1n;
  for (const { requirement } of items.filter(isMultiple)) {
    if (typeof requirement !== "bigint" || requirement === 0n) {
      return impossible(`no bigint is a multiple of ${String(requirement)}`);
    }
    step = leastCommon(step, requirement < 0n ? -requirement : requirement);
  }
  const { min, max } = limits;
  const usual = step > 100n ? 10n * step : BigInt(USUAL);
  let low = -usual;
  let high = usual;
  if (min !== undefined && max !== undefined) [low, high] = [min, max];
  else if (min !== undefined && min > low) {
    low = min;
    if (high < low + usual) high = low + usual;
  } else if (max !== undefined && max < high) {
    high = max;
    if (low > high - usual) low = high - usual;
  }
  // Division truncates towards zero.
  const first = low / step + (low > 0n && low % step !== 0n ? 1n : 0n);
  const last = high / step - (high < 0n && high % step !== 0n ? 1n : 0n);
  if (first > last) {
    return impossible(`no multiple of ${step} lies between ${low} and ${high}`);
  }
  const width = last - first + 1n;
  if (width <= BigInt(LISTED) && hasHoles(items)) {
    const values = Array.from(
      { length: Number(width) },
      (_, i) => (first + BigInt(i)) * step,
    );
    return oneOf(values, pipe);
  }
  const draw: Draw<bigint> = (random) =>
    (first + bigintBelow(random, width)) * step;
  // A multiple of the common step is one of every step by construction.
  const checked =
    !certain ||
    !pipe.within(BIGINT_LIMITS) ||
    // A bound of another type may be infinite, which no bigint is.
    items.some(({ requirement }) => typeof requirement === "number");
  return checked
    ? drawFrom([() => ({ draw })], pipe, ATTEMPTS, "bigint")
    : { proven: pipe.known, draw };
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
  return planInput(withLaterBounds(pipe), (items, certain) =>
    planDate(items, certain, pipe),
  );
}

function planDate(
  items: readonly PipeItem[],
  certain: boolean,
  pipe: Pipe,
): Leaf<Date> {
  const limits = readLimits(items, instantBound);
  const reason = conflict({
    min: Math.max(limits.min ?? -LAST_INSTANT, -LAST_INSTANT),
    max: Math.min(limits.max ?? LAST_INSTANT, LAST_INSTANT),
  });
  if (reason) return impossible(reason);
  const { min, max } = limits;
  let draw: Draw<Date>;
  if (min === undefined && max === undefined) {
    draw = (random, faker) =>
      new Date(latestInstant(faker) - Math.floor(random() * YEAR));
  } else {
    draw = (random, faker) => {
      let low = min;
      let high = max;
      if (low === undefined || high === undefined) {
        const now = latestInstant(faker);
        [low, high] = fitWindow(now - YEAR, now, min, max);
      }
      return new Date(
        intBetween(
          random,
          Math.max(low, -LAST_INSTANT),
          Math.min(high, LAST_INSTANT),
        ),
      );
    };
  }
  return certain && pipe.within(LIMITS)
    ? { proven: pipe.known, draw }
    : drawFrom([() => ({ draw })], pipe, ATTEMPTS, "date");
}
