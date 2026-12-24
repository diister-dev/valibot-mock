import { TAIL } from "./pattern-chars.ts";
import {
  bounded,
  clip,
  complementary,
  contains,
  fromPredicate,
  type Lengths,
  NEVER,
  pick,
  sum,
  union,
  UnsupportedPattern,
  ZERO,
} from "./pattern-lengths.ts";

/** A fixed sequence of classes: `ids`. */
export const RUN = 0;
/** One class (`id`) repeated as often as the length asks. */
export const SPAN = 1;
export const SEQUENCE = 2;
export const CHOICE = 3;
/** `kids[0]`, `min` to `max` times. */
export const REPEAT = 4;
/** `kids[0]`, remembered as group `id`. */
export const CAPTURE = 5;
/** The text of group `id` again. */
export const REFERENCE = 6;
/** Zero-width: `kids[0]` matches everything from here to the end. */
export const AHEAD = 7;
/** Zero-width: `kids[0]` matches everything from the start to here. */
export const BEHIND = 8;
/** Zero-width `\b`. */
export const BOUNDARY = 9;
/** Zero-width `\B`. */
export const NO_BOUNDARY = 10;
/** Zero-width: the next character, if any, belongs to class `id`. */
export const NEXT_IN = 11;
/** Zero-width: the previous character, if any, belongs to class `id`. */
export const PREVIOUS_IN = 12;
/** Zero-width: all following characters belong to class `id`. */
export const REST_IN = 13;

/** Lengths up to which per-length decisions are remembered by a node. */
const MEMO_LENGTH = 4096;
/** Elementary steps allowed when working out the lengths of one repetition. */
const REPEAT_WORK = 5_000_000;
/** Longest run a fixed repetition is unrolled into. */
const UNROLL = 64;

/**
 * A pattern, with every length it can take up to the builder's limit. One
 * class for all kinds keeps property access monomorphic while drawing.
 */
export class PatternNode {
  readonly kind: number;
  /** Unique within a plan. */
  readonly index: number;
  lengths: Lengths;
  kids: readonly PatternNode[] = [];
  ids: readonly number[] = [];
  id = 0;
  min = 0;
  max = 0;

  /** SEQUENCE: the lengths reachable by the kids after each kid. */
  after: Lengths[] = [];
  /** SEQUENCE: how many kids, from each one on, can vary in length. */
  flexible: number[] = [];
  /**
   * REPEAT of an element with scattered lengths: the element's lengths beyond
   * `base`, and the fewest copies whose extras add up to each total.
   */
  extras: readonly number[] = [];
  /** The element's shortest non-empty length. */
  base = 0;
  fewest: Int32Array | null = null;

  /** Per total length: what a decision may choose from. Filled on demand. */
  private readonly memo: Array<Lengths | undefined> = [];
  private readonly memos: Array<Array<Lengths | undefined>> = [];
  private readonly viable: Array<readonly PatternNode[] | undefined> = [];

  constructor(kind: number, index: number, lengths: Lengths) {
    this.kind = kind;
    this.index = index;
    this.lengths = lengths;
  }

  get shortest(): number {
    return this.lengths[0]!;
  }

  get longest(): number {
    return this.lengths[this.lengths.length - 1]!;
  }

  /** CHOICE: the kids able to take exactly `total` units. */
  kidsFor(total: number): readonly PatternNode[] {
    const known = this.viable[total];
    if (known) return known;
    const kids = this.kids.filter((kid) => contains(kid.lengths, total));
    if (total <= MEMO_LENGTH) this.viable[total] = kids;
    return kids;
  }

  /** SEQUENCE: how much of `total` the kid at `at` takes. */
  share(at: number, total: number, random: () => number): number {
    const own = this.kids[at]!.lengths;
    const lo = own[0]!;
    if (own.length === 2 && own[1] === lo) return lo;
    const rest = this.after[at]!;
    if (own.length === 2 && rest.length === 2) {
      const from = Math.max(lo, total - rest[1]!);
      const to = Math.min(own[1]!, total - rest[0]!);
      if (from >= to) return from;
      // Spread the slack fairly over the kids that can take some: a uniform
      // draw would let the first one swallow half of it every time.
      const slack = total - lo - rest[0]!;
      const fair = lo + Math.ceil((2 * slack) / this.flexible[at]!);
      const top = Math.max(from, Math.min(to, fair));
      return from + Math.floor(random() * (top - from + 1));
    }
    let memo = this.memos[at];
    if (!memo) this.memos[at] = memo = [];
    let options = memo[total];
    if (!options) {
      options = complementary(own, rest, total);
      if (total <= MEMO_LENGTH) memo[total] = options;
    }
    return pick(options, random);
  }

  /** REPEAT: the numbers of copies able to take exactly `total` units. */
  copiesFor(total: number): Lengths {
    const known = this.memo[total];
    if (known) return known;
    const element = this.kids[0]!.lengths;
    const lo = this.fewest ? this.base : element[0]!;
    let copies: Lengths;
    if (this.fewest) {
      const { fewest, min } = this;
      const most = Math.min(this.max, Math.floor(total / lo));
      const offsets = fromPredicate(
        Math.max(-1, most - min),
        (n) => fewest[total - (n + min) * lo]! <= n + min,
      );
      copies = offsets.map((n) => n + min);
    } else {
      const hi = element[1]!;
      copies = [
        Math.max(this.min, Math.ceil(total / hi)),
        Math.min(this.max, Math.floor(total / lo)),
      ];
    }
    if (total <= MEMO_LENGTH) this.memo[total] = copies;
    return copies;
  }
}

/** Zero-width kinds never take part in the length arithmetic. */
export const isZeroWidth = (node: PatternNode): boolean => node.kind >= AHEAD;

const MAX_NODES = 50_000;

/**
 * Makes nodes, simplifying as it goes. Lengths beyond `limit` are ignored:
 * they could not be part of a string that fits.
 */
export class NodeBuilder {
  readonly limit: number;
  /** Zero-width nodes made so far. */
  conditions = 0;
  private count = 0;
  private readonly characters = new Map<number, PatternNode>();

  constructor(limit: number) {
    this.limit = limit;
  }

  private node(kind: number, lengths: Lengths): PatternNode {
    if (++this.count > MAX_NODES) {
      throw new UnsupportedPattern("it is too large");
    }
    return new PatternNode(kind, this.count, lengths);
  }

  never(): PatternNode {
    return this.node(RUN, NEVER);
  }

  run(ids: readonly number[]): PatternNode {
    const node = this.node(
      RUN,
      ids.length <= this.limit ? [ids.length, ids.length] : NEVER,
    );
    node.ids = ids;
    return node;
  }

  /**
   * One character of class `id`. Shared, so that a list of thousands of words
   * weighs one node a word and not one a letter.
   */
  char(id: number, width: number): PatternNode {
    let node = this.characters.get(id);
    if (!node) {
      node = this.run(width === 2 ? [id, TAIL] : [id]);
      this.characters.set(id, node);
    }
    return node;
  }

  span(id: number, min: number, max: number): PatternNode {
    if (min === max && min <= UNROLL) {
      return this.run(new Array<number>(min).fill(id));
    }
    const node = this.node(
      SPAN,
      min <= this.limit ? [min, Math.min(max, this.limit)] : NEVER,
    );
    node.id = id;
    return node;
  }

  zeroWidth(kind: number, id: number, body?: PatternNode): PatternNode {
    this.conditions++;
    const node = this.node(kind, ZERO);
    node.id = id;
    if (body) node.kids = [body];
    return node;
  }

  capture(group: number, body: PatternNode, length?: number): PatternNode {
    const node = this.node(
      CAPTURE,
      length === undefined ? body.lengths : clip(body.lengths, length, length),
    );
    node.id = group;
    node.kids = [body];
    return node;
  }

  reference(group: number, length: number): PatternNode {
    const node = this.node(
      REFERENCE,
      length <= this.limit ? [length, length] : NEVER,
    );
    node.id = group;
    return node;
  }

  choice(options: readonly PatternNode[]): PatternNode {
    const kids = options.filter((option) => option.lengths.length > 0);
    if (kids.length === 0) return this.never();
    if (kids.length === 1) return kids[0]!;
    const node = this.node(CHOICE, union(kids.map((kid) => kid.lengths)));
    node.kids = kids;
    return node;
  }

  sequence(parts: readonly PatternNode[]): PatternNode {
    const kids: PatternNode[] = [];
    let run: PatternNode[] = [];
    const flush = () => {
      if (run.length === 1) kids.push(run[0]!);
      if (run.length > 1) kids.push(this.run(run.flatMap(({ ids }) => ids)));
      run = [];
    };
    for (const part of parts) {
      if (part.lengths.length === 0) return this.never();
      const inner = part.kind === SEQUENCE ? part.kids : [part];
      for (const kid of inner) {
        if (kid.kind === RUN) {
          if (kid.ids.length > 0) run.push(kid);
        } else {
          flush();
          kids.push(kid);
        }
      }
    }
    flush();
    if (kids.length === 0) return this.run([]);
    if (kids.length === 1) return kids[0]!;
    const after: Lengths[] = new Array(kids.length);
    const flexible: number[] = new Array(kids.length);
    let rest: Lengths = ZERO;
    let free = 0;
    for (let i = kids.length - 1; i >= 0; i--) {
      const kid = kids[i]!;
      if (kid.shortest !== kid.longest) free++;
      after[i] = rest;
      flexible[i] = Math.max(1, free);
      rest = sum(kid.lengths, rest, this.limit);
    }
    const node = this.node(SEQUENCE, rest);
    node.kids = kids;
    node.after = after;
    node.flexible = flexible;
    return node;
  }

  repeat(element: PatternNode, min: number, max: number): PatternNode {
    if (max === 0) return this.run([]);
    if (element.lengths.length === 0) {
      return min === 0 ? this.run([]) : element;
    }
    // Zero-width elements: once is as good as many times.
    if (element.longest === 0) return min === 0 ? this.run([]) : element;
    if (min === 1 && max === 1) return element;
    if (element.kind === RUN) {
      const { ids } = element;
      if (ids.length === 1) return this.span(ids[0]!, min, max);
      if (min === max && ids.length * min <= UNROLL) {
        return this.run(Array.from({ length: min }, () => ids).flat());
      }
    }
    // Copies that may be empty are left out rather than drawn as empty.
    const least = element.shortest === 0 ? 0 : min;
    const lengths = clip(element.lengths, 1, this.limit);
    const node = this.node(REPEAT, NEVER);
    node.kids = [element];
    node.min = least;
    node.max = max;
    if (lengths.length === 2) {
      node.kids = [this.withLengths(element, lengths)];
      node.lengths = this.contiguousRepeat(lengths[0]!, lengths[1]!, node);
    } else {
      node.lengths = this.scatteredRepeat(lengths, node);
    }
    return node;
  }

  /** The element with its empty case removed from the arithmetic. */
  private withLengths(element: PatternNode, lengths: Lengths): PatternNode {
    if (element.lengths === lengths) return element;
    const node = this.node(CHOICE, lengths);
    node.kids = [element];
    return node;
  }

  private contiguousRepeat(lo: number, hi: number, node: PatternNode): Lengths {
    const { limit } = this;
    const pairs: number[] = node.min === 0 ? [0, 0] : [];
    let copies = Math.max(1, node.min);
    for (; copies <= node.max && copies * lo <= limit; copies++) {
      const from = copies * lo;
      // From here on, consecutive counts leave no gap between them.
      const joined = (copies + 1) * lo <= copies * hi + 1;
      const to = Math.min(limit, joined ? node.max * hi : copies * hi);
      const last = pairs.length - 1;
      if (last > 0 && from <= pairs[last]! + 1) {
        pairs[last] = Math.max(to, pairs[last]!);
      } else {
        pairs.push(from, to);
      }
      if (joined) break;
      bounded(pairs);
    }
    return pairs;
  }

  private scatteredRepeat(lengths: Lengths, node: PatternNode): Lengths {
    const { limit } = this;
    const lo = lengths[0]!;
    const extras: number[] = [];
    for (let i = 0; i < lengths.length && extras.length < 64; i += 2) {
      for (
        let n = Math.max(lo + 1, lengths[i]!);
        n <= lengths[i + 1]! && extras.length < 64;
        n++
      ) {
        extras.push(n - lo);
      }
    }
    const most = Math.min(node.max, Math.floor(limit / lo));
    // With any number of copies allowed, the lengths follow from each other;
    // otherwise every count has to be looked at.
    const free = node.min <= 1 && most === Math.floor(limit / lo);
    let work = limit * extras.length;
    for (let n = node.min; !free && n <= most && work <= REPEAT_WORK; n++) {
      work += limit - n * lo;
    }
    if (work > REPEAT_WORK) {
      throw new UnsupportedPattern("its repetitions are too irregular");
    }
    const fewest = new Int32Array(limit + 1).fill(0x7fffffff);
    fewest[0] = 0;
    for (let total = 1; total <= limit; total++) {
      let best = 0x7fffffff;
      for (const extra of extras) {
        if (extra > total) break;
        const before = fewest[total - extra]!;
        if (before < best - 1) best = before + 1;
      }
      fewest[total] = best;
    }
    const reachable = new Uint8Array(limit + 1);
    if (free) {
      reachable[0] = 1;
      for (let total = lo; total <= limit; total++) {
        const extra = extras.some(
          (n) => n <= total - lo && reachable[total - lo - n] === 1,
        );
        if (extra || reachable[total - lo] === 1) reachable[total] = 1;
      }
      reachable[0] = node.min === 0 ? 1 : 0;
    }
    for (let copies = node.min; !free && copies <= most; copies++) {
      const from = copies * lo;
      for (let extra = 0; from + extra <= limit; extra++) {
        if (fewest[extra]! <= copies) reachable[from + extra] = 1;
      }
    }
    node.base = lo;
    node.extras = extras;
    node.fewest = fewest;
    return bounded(fromPredicate(limit, (n) => reachable[n] === 1));
  }
}
