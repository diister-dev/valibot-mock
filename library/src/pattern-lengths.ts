/**
 * Sets of string lengths, as sorted disjoint inclusive intervals flattened
 * into one array: `[lo0, hi0, lo1, hi1, …]`. Nearly every set met in practice
 * is one or two intervals, whatever the size of the numbers in it.
 */
export type Lengths = readonly number[];

/**
 * The pattern is outside what the engine handles within its work budget. It
 * never leaves the engine: `planString` turns it into an `infeasible` reason.
 */
export class UnsupportedPattern extends Error {}

export const NEVER: Lengths = [];
export const ZERO: Lengths = [0, 0];

const MAX_INTERVALS = 20_000;

/** Refuses a set too large to be combined with others. */
export function bounded(set: Lengths): Lengths {
  if (set.length <= 2 * MAX_INTERVALS) return set;
  throw new UnsupportedPattern("its possible lengths are too scattered");
}

/** Sorts and merges intervals given as pairs. Consumes `pairs`. */
function normalize(pairs: Array<[number, number]>): Lengths {
  if (pairs.length === 0) return NEVER;
  pairs.sort((a, b) => a[0] - b[0]);
  const out: number[] = [];
  for (const [lo, hi] of pairs) {
    const last = out.length - 1;
    if (last > 0 && lo <= out[last]! + 1) {
      if (hi > out[last]!) out[last] = hi;
    } else {
      out.push(lo, hi);
    }
  }
  return bounded(out);
}

export function union(sets: readonly Lengths[]): Lengths {
  if (sets.length === 1) return sets[0]!;
  const pairs: Array<[number, number]> = [];
  for (const set of sets) {
    for (let i = 0; i < set.length; i += 2) pairs.push([set[i]!, set[i + 1]!]);
  }
  return normalize(pairs);
}

/** Every `a + b` that does not exceed `limit`. */
export function sum(a: Lengths, b: Lengths, limit: number): Lengths {
  if (a.length === 0 || b.length === 0) return NEVER;
  if (a.length === 2 && b.length === 2) {
    const lo = a[0]! + b[0]!;
    return lo > limit ? NEVER : [lo, Math.min(limit, a[1]! + b[1]!)];
  }
  if (a.length * b.length > 4096) return denseSum(a, b, limit);
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < a.length; i += 2) {
    for (let j = 0; j < b.length; j += 2) {
      const lo = a[i]! + b[j]!;
      if (lo > limit) break;
      pairs.push([lo, Math.min(limit, a[i + 1]! + b[j + 1]!)]);
    }
  }
  return normalize(pairs);
}

/** `sum` for scattered sets: marks interval edges instead of sorting pairs. */
function denseSum(a: Lengths, b: Lengths, limit: number): Lengths {
  if (a.length * b.length > 40_000_000 || limit > 2_000_000) {
    throw new UnsupportedPattern("its possible lengths are too scattered");
  }
  const edges = new Int32Array(limit + 2);
  for (let i = 0; i < a.length; i += 2) {
    for (let j = 0; j < b.length; j += 2) {
      const lo = a[i]! + b[j]!;
      if (lo > limit) break;
      edges[lo]!++;
      edges[Math.min(limit, a[i + 1]! + b[j + 1]!) + 1]!--;
    }
  }
  let depth = 0;
  return bounded(fromPredicate(limit, (n) => (depth += edges[n]!) > 0));
}

/** The lengths `0..limit` accepted by `keep`, which is called in order. */
export function fromPredicate(
  limit: number,
  keep: (length: number) => boolean,
): Lengths {
  const out: number[] = [];
  let open = false;
  for (let n = 0; n <= limit; n++) {
    const kept = keep(n);
    if (kept && !open) out.push(n);
    if (!kept && open) out.push(n - 1);
    open = kept;
  }
  if (open) out.push(limit);
  return out;
}

export function clip(set: Lengths, lo: number, hi: number): Lengths {
  if (set.length === 0 || (set[0]! >= lo && set[set.length - 1]! <= hi)) {
    return set;
  }
  const out: number[] = [];
  for (let i = 0; i < set.length; i += 2) {
    const a = Math.max(lo, set[i]!);
    const b = Math.min(hi, set[i + 1]!);
    if (a <= b) out.push(a, b);
  }
  return out;
}

export function intersect(a: Lengths, b: Lengths): Lengths {
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i]!, b[j]!);
    const hi = Math.min(a[i + 1]!, b[j + 1]!);
    if (lo <= hi) out.push(lo, hi);
    if (a[i + 1]! < b[j + 1]!) i += 2;
    else j += 2;
  }
  return out;
}

/** The lengths `n` of `own` for which `total - n` is in `rest`. */
export function complementary(
  own: Lengths,
  rest: Lengths,
  total: number,
): Lengths {
  const mirrored: number[] = [];
  for (let i = rest.length - 2; i >= 0; i -= 2) {
    mirrored.push(total - rest[i + 1]!, total - rest[i]!);
  }
  return intersect(own, mirrored);
}

export function contains(set: Lengths, length: number): boolean {
  if (set.length === 2) return length >= set[0]! && length <= set[1]!;
  let lo = 0;
  let hi = set.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (length < set[2 * mid]!) hi = mid - 1;
    else if (length > set[2 * mid + 1]!) lo = mid + 1;
    else return true;
  }
  return false;
}

/** Uniform draw among the members of a non-empty set. */
export function pick(set: Lengths, random: () => number): number {
  if (set.length === 2) {
    const lo = set[0]!;
    const span = set[1]! - lo;
    return span === 0 ? lo : lo + Math.floor(random() * (span + 1));
  }
  let size = 0;
  for (let i = 0; i < set.length; i += 2) size += set[i + 1]! - set[i]! + 1;
  let rank = Math.floor(random() * size);
  for (let i = 0; i < set.length; i += 2) {
    const width = set[i + 1]! - set[i]! + 1;
    if (rank < width) return set[i]! + rank;
    rank -= width;
  }
  return set[set.length - 1]!;
}
