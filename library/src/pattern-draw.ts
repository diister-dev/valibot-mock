import { ANY, type CharTable, EMPTY, TAIL } from "./pattern-chars.ts";
import { contains, pick } from "./pattern-lengths.ts";
import {
  AHEAD,
  BEHIND,
  BOUNDARY,
  CAPTURE,
  CHOICE,
  NEXT_IN,
  NO_BOUNDARY,
  type PatternNode,
  PREVIOUS_IN,
  REFERENCE,
  REPEAT,
  REST_IN,
  RUN,
  SEQUENCE,
  SPAN,
} from "./pattern-nodes.ts";

type Random = () => number;

/** The first pattern is drawn freely, and the others merged into it. */
export const FREE = 0;
/** Every pattern is placed where the previous ones let it. */
export const SEARCH = 1;
/** The same, as close to one side as possible, to leave room for the next. */
export const PACKED = 2;
type Mode = typeof FREE | typeof SEARCH | typeof PACKED;

/** Random placements of one pattern tried before searching for one. */
const PLACEMENTS = 4;
/** Elementary search steps a draw may take before it counts as a miss. */
const SEARCH_WORK = 100_000;
/** Buffers above this many slots are not kept between draws. */
const KEPT_SLOTS = 1 << 16;

export interface Drawing {
  readonly chars: CharTable;
  /** Patterns covering the whole string, the one that shapes it first. */
  readonly patterns: readonly PatternNode[];
  /** Whether some pattern repeats a captured text. */
  readonly references: boolean;
  /**
   * Whether to merge the other patterns and the zero-width conditions into the
   * main one, or to leave them all to a final check.
   */
  merges: boolean;
}

/**
 * The string being drawn, as one class id per UTF-16 unit: patterns narrow the
 * classes, and characters are only drawn once every pattern has had its say.
 *
 * One instance is shared by all plans. It holds nothing between two draws but
 * its buffers.
 */
class Canvas {
  private drawing!: Drawing;
  private random!: Random;
  private size = 0;
  /** What every unit must satisfy so far. */
  private slots = new Int32Array(256);
  /** The unit each unit repeats: itself unless a backreference is there. */
  private origins = new Int32Array(256);
  /** Where a pattern is laid out before being merged into `slots`. */
  private draftSlots = new Int32Array(256);
  private draftOrigins = new Int32Array(256);
  /** Layout target: the slots themselves, or the draft. */
  private ids = this.slots;
  private links = this.origins;
  private readonly captures: number[] = [];
  /** Zero-width conditions met on the way, applied once the text is laid out. */
  private readonly conditions: PatternNode[] = [];
  private readonly places: number[] = [];
  /** Search state: end positions by node and start, and work left. */
  private readonly ends = new Map<number, readonly number[]>();
  private work = 0;
  private packed = false;
  /** Search steps taken by all draws so far, for callers on a budget. */
  spent = 0;

  /**
   * One string of `size` units, or null when the patterns could not be
   * reconciled. When searching, the pattern at `first` goes first.
   */
  draw(
    drawing: Drawing,
    size: number,
    random: Random,
    mode: Mode,
    first: number,
  ): string | null {
    this.drawing = drawing;
    this.random = random;
    this.size = size;
    this.conditions.length = 0;
    this.places.length = 0;
    this.captures.length = 0;
    this.work = SEARCH_WORK;
    if (size > this.slots.length) this.resize(size);
    const { patterns } = drawing;
    try {
      this.ids = this.slots;
      this.links = this.origins;
      if (drawing.references) {
        for (let i = 0; i < size; i++) this.origins[i] = i;
      }
      this.packed = mode === PACKED;
      if (mode !== FREE && drawing.merges) {
        this.slots.fill(ANY, 0, size);
        for (let i = 0; i < patterns.length; i++) {
          const pattern = patterns[(first + i) % patterns.length]!;
          if (!this.search(pattern, 0, size)) return null;
        }
      } else {
        this.lay(patterns[0]!, size, 0);
        for (let i = 1; i < patterns.length && drawing.merges; i++) {
          if (!this.overlay(patterns[i]!, 0, size)) return null;
        }
      }
      // Conditions may bring their own: the list grows while it is read.
      const count = drawing.merges ? Number.POSITIVE_INFINITY : 0;
      for (let i = 0; i < this.conditions.length && i < count; i++) {
        if (!this.impose(this.conditions[i]!, this.places[i]!)) return null;
      }
      return this.write();
    } finally {
      this.spent += SEARCH_WORK - this.work;
      if (this.slots.length > KEPT_SLOTS) this.resize(256);
      if (this.ends.size > 0) this.ends.clear();
    }
  }

  private resize(size: number): void {
    this.slots = new Int32Array(size);
    this.origins = new Int32Array(size);
    this.draftSlots = new Int32Array(size);
    this.draftOrigins = new Int32Array(size);
  }

  /** Draws the characters. */
  private write(): string {
    const { random, slots, size } = this;
    const { tables } = this.drawing.chars;
    let text = "";
    if (this.drawing.references) {
      const chosen: string[] = new Array(size);
      for (let i = 0; i < size; i++) {
        const origin = this.originOf(i);
        const table = tables[slots[origin]!];
        if (origin === i) {
          chosen[i] = table ? table[Math.floor(random() * table.length)]! : "";
        }
        text += chosen[origin]!;
      }
      return text;
    }
    for (let i = 0; i < size; i++) {
      const id = slots[i]!;
      if (id < 0) continue;
      const table = tables[id]!;
      const count = table.length;
      text += count === 1 ? table[0]! : table[Math.floor(random() * count)]!;
    }
    return text;
  }

  /** Lays `node` out on exactly `total` units from `at`, freely. */
  private lay(node: PatternNode, total: number, at: number): void {
    const { ids } = this;
    switch (node.kind) {
      case RUN: {
        const run = node.ids;
        for (let i = 0; i < run.length; i++) ids[at + i] = run[i]!;
        return;
      }
      case SPAN: {
        const { id } = node;
        for (let i = at; i < at + total; i++) ids[i] = id;
        return;
      }
      case SEQUENCE: {
        const { kids } = node;
        let left = total;
        let place = at;
        for (let i = 0; i < kids.length; i++) {
          const length = node.share(i, left, this.random);
          this.lay(kids[i]!, length, place);
          place += length;
          left -= length;
        }
        return;
      }
      case CHOICE: {
        const options = node.kidsFor(total);
        const { length } = options;
        const rank = length > 1 ? Math.floor(this.random() * length) : 0;
        this.lay(options[rank]!, total, at);
        return;
      }
      case REPEAT:
        this.layRepeat(node, total, at);
        return;
      case CAPTURE:
        this.captures[node.id] = at;
        this.lay(node.kids[0]!, total, at);
        return;
      case REFERENCE: {
        const from = this.captures[node.id] ?? at;
        for (let i = 0; i < total; i++) {
          // Text laid out in the draft may repeat text already in place.
          const place = from + i;
          ids[at + i] = ids === this.slots ? ids[place]! : ANY;
          this.links[at + i] = place;
        }
        return;
      }
      default:
        this.conditions.push(node);
        this.places.push(at);
    }
  }

  private layRepeat(node: PatternNode, total: number, at: number): void {
    if (total === 0) return;
    const { random } = this;
    const element = node.kids[0]!;
    const counts = node.copiesFor(total);
    let copies: number;
    if (counts.length === 2) {
      const lo = counts[0]!;
      const spread = counts[1]! - lo;
      // Squared, to favour few long parts over many short ones.
      const r = spread > 0 ? random() : 0;
      copies = lo + Math.floor(r * r * (spread + 1));
    } else {
      copies = pick(counts, random);
    }
    let left = total;
    let place = at;
    if (node.fewest) {
      const { base, extras, fewest } = node;
      left -= copies * base;
      for (; copies > 0; copies--) {
        let options = 0;
        const skippable = fewest[left]! < copies;
        if (skippable) options++;
        for (let i = 0; i < extras.length && extras[i]! <= left; i++) {
          if (fewest[left - extras[i]!]! < copies) options++;
        }
        let rank = options > 1 ? Math.floor(random() * options) : 0;
        let extra = 0;
        if (!skippable || rank-- > 0) {
          for (let i = 0; i < extras.length; i++) {
            if (extras[i]! > left || fewest[left - extras[i]!]! >= copies) {
              continue;
            }
            extra = extras[i]!;
            if (rank-- === 0) break;
          }
        }
        this.lay(element, base + extra, place);
        place += base + extra;
        left -= extra;
      }
      return;
    }
    const lo = element.shortest;
    const hi = element.longest;
    for (; copies > 0; copies--) {
      const from = Math.max(lo, left - (copies - 1) * hi);
      let length = from;
      if (copies === 1) {
        length = left;
      } else if (lo !== hi) {
        const fair = Math.floor((2 * left) / copies) - lo;
        const to = Math.min(hi, left - (copies - 1) * lo, Math.max(from, fair));
        length = from + Math.floor(random() * (to - from + 1));
      }
      this.lay(element, length, place);
      place += length;
      left -= length;
    }
  }

  /** The first unit that unit `at` repeats. */
  private originOf(at: number): number {
    const { origins } = this;
    let origin = at;
    while (origins[origin]! !== origin) origin = origins[origin]!;
    return origin;
  }

  /** The class unit `at` would have with `id` imposed too, or EMPTY. */
  private narrowed(at: number, id: number): number {
    const own = this.slots[at]!;
    if (id > TAIL && own > TAIL) return this.drawing.chars.meet(own, id);
    // Half of a two-unit character. A class that may accept such characters
    // is given the benefit of the doubt: `^.+$` covers a pair with one `.`.
    const other = id === TAIL ? own : id;
    const { classes } = this.drawing.chars;
    return other === TAIL || !classes[other]!.complete ? TAIL : EMPTY;
  }

  private narrow(at: number, id: number): boolean {
    const place = this.drawing.references ? this.originOf(at) : at;
    const kept = this.narrowed(place, id);
    if (kept === EMPTY) return false;
    this.slots[place] = kept;
    return true;
  }

  /** Makes two units the same character. */
  private link(at: number, to: number): boolean {
    const a = this.originOf(at);
    const b = this.originOf(to);
    if (a === b) return true;
    const first = Math.min(a, b);
    const second = Math.max(a, b);
    const kept = this.narrowed(first, this.slots[second]!);
    if (kept === EMPTY) return false;
    this.slots[first] = kept;
    this.origins[second] = first;
    return true;
  }

  /** Requires units `from` to `to` to match `node`, wherever that is possible. */
  private overlay(node: PatternNode, from: number, to: number): boolean {
    if (!contains(node.lengths, to - from)) return false;
    const { references } = this.drawing;
    const pending = this.conditions.length;
    const attempts = this.packed ? 0 : PLACEMENTS;
    for (let attempt = 0; attempt < attempts; attempt++) {
      this.ids = this.draftSlots;
      this.links = this.draftOrigins;
      if (references) {
        for (let i = from; i < to; i++) this.draftOrigins[i] = i;
      }
      this.lay(node, to - from, from);
      this.ids = this.slots;
      this.links = this.origins;
      if (references ? this.mergeLinked(from, to) : this.merge(from, to)) {
        return true;
      }
      this.conditions.length = pending;
      this.places.length = pending;
    }
    return this.search(node, from, to);
  }

  private merge(from: number, to: number): boolean {
    const { slots, draftSlots } = this;
    const { chars } = this.drawing;
    for (let i = from; i < to; i++) {
      const own = slots[i]!;
      const id = draftSlots[i]!;
      if (id === ANY || id === own) {
        draftSlots[i] = own;
        continue;
      }
      const kept =
        own > ANY && id > ANY ? chars.meet(own, id) : this.narrowed(i, id);
      if (kept === EMPTY) return false;
      draftSlots[i] = kept;
    }
    for (let i = from; i < to; i++) slots[i] = draftSlots[i]!;
    return true;
  }

  private mergeLinked(from: number, to: number): boolean {
    const slots = this.slots.slice(0, this.size);
    const origins = this.origins.slice(0, this.size);
    for (let i = from; i < to; i++) {
      const link = this.draftOrigins[i]!;
      if (
        link === i ? !this.narrow(i, this.draftSlots[i]!) : !this.link(i, link)
      ) {
        this.slots.set(slots);
        this.origins.set(origins);
        return false;
      }
    }
    return true;
  }

  private impose(node: PatternNode, at: number): boolean {
    const { size } = this;
    switch (node.kind) {
      case AHEAD:
        return this.overlay(node.kids[0]!, at, size);
      case BEHIND:
        return this.overlay(node.kids[0]!, 0, at);
      case NEXT_IN:
        return at === size || this.narrow(at, node.id);
      case PREVIOUS_IN:
        return at === 0 || this.narrow(at - 1, node.id);
      case REST_IN:
        // More than is asked for, hence optional: the text may stop matching
        // the gap before the banned character.
        for (let i = at; i < size; i++) this.narrow(i, node.id);
        return true;
      case BOUNDARY:
      case NO_BOUNDARY:
        return this.imposeBoundary(node.kind === BOUNDARY, at);
      default:
        return true;
    }
  }

  private imposeBoundary(boundary: boolean, at: number): boolean {
    const { size } = this;
    const { word, other } = this.drawing.chars.boundary!;
    // Outside the string counts as a non-word character.
    if (at === 0 || at === size) {
      if (size === 0) return !boundary;
      return this.narrow(at === 0 ? 0 : size - 1, boundary ? word : other);
    }
    const wordFirst = this.random() < 0.5;
    for (const left of wordFirst ? [word, other] : [other, word]) {
      const right = boundary === (left === word) ? other : word;
      const before = this.drawing.references ? this.originOf(at - 1) : at - 1;
      const after = this.drawing.references ? this.originOf(at) : at;
      if (
        this.narrowed(before, left) !== EMPTY &&
        this.narrowed(after, right) !== EMPTY
      ) {
        return (
          this.separate(at - 1, left, other) && this.separate(at, right, other)
        );
      }
    }
    return false;
  }

  /** Free text next to a word is best kept apart by a space. */
  private separate(at: number, id: number, other: number): boolean {
    const free = id === other && this.slots[at] === ANY;
    return this.narrow(at, free ? this.drawing.chars.boundary!.space : id);
  }

  /**
   * Lays `node` out on units `from` to `to` through positions known to be
   * compatible with what is already required there.
   */
  private search(node: PatternNode, from: number, to: number): boolean {
    if (!contains(node.lengths, to - from)) return false;
    this.ends.clear();
    return (
      this.endsOf(node, from, to).includes(to) && this.fit(node, from, to, to)
    );
  }

  /** Where `node` may end when it starts at `at`, in increasing order. */
  private endsOf(node: PatternNode, at: number, to: number): readonly number[] {
    if (node.kind >= AHEAD) return [at];
    const key = node.index * (this.size + 1) + at;
    const known = this.ends.get(key);
    if (known) return known;
    const ends = this.computeEnds(node, at, to);
    this.ends.set(key, ends);
    return ends;
  }

  private accepts(at: number, id: number): boolean {
    this.work--;
    const place = this.drawing.references ? this.originOf(at) : at;
    return this.narrowed(place, id) !== EMPTY;
  }

  private computeEnds(
    node: PatternNode,
    at: number,
    to: number,
  ): readonly number[] {
    if (this.work <= 0 || to - at < node.shortest) return [];
    switch (node.kind) {
      case RUN: {
        const run = node.ids;
        for (let i = 0; i < run.length; i++) {
          if (!this.accepts(at + i, run[i]!)) return [];
        }
        return [at + run.length];
      }
      case SPAN:
        return this.spanEnds(node, [at], to);
      case SEQUENCE:
        return this.stages(node, at, to).pop()!;
      case CHOICE:
        return this.union(
          node.kids.map((kid) => this.endsOf(kid, at, to)),
          to,
        );
      case REPEAT:
        if (isFree(node, to - at)) {
          return this.reached(node, at, to).slice(node.min);
        }
        return this.union(this.stages(node, at, to).slice(node.min), to);
      case CAPTURE:
        return this.endsOf(node.kids[0]!, at, to).filter((end) =>
          contains(node.lengths, end - at),
        );
      default:
        return [at + node.shortest];
    }
  }

  /** Where `node` may end from any of the increasing `starts`. */
  private endsFrom(
    node: PatternNode,
    starts: readonly number[],
    to: number,
  ): readonly number[] {
    if (node.kind === SPAN) return this.spanEnds(node, starts, to);
    return this.union(
      starts.map((start) => this.endsOf(node, start, to)),
      to,
    );
  }

  /** The same for a SPAN, in one pass however long it is. */
  private spanEnds(
    node: PatternNode,
    starts: readonly number[],
    to: number,
  ): readonly number[] {
    const { id, shortest, longest } = node;
    const ends: number[] = [];
    /** End of the units known to be accepted, and next end to report. */
    let accepted = 0;
    let next = 0;
    for (const start of starts) {
      const last = Math.min(to, start + longest);
      if (accepted < start) accepted = start;
      while (accepted < last && this.accepts(accepted, id)) accepted++;
      const top = Math.min(accepted, last);
      for (next = Math.max(next, start + shortest); next <= top; next++) {
        ends.push(next);
      }
    }
    return ends;
  }

  /** The union of increasing lists of positions up to `to`, in order. */
  private union(
    lists: ReadonlyArray<readonly number[]>,
    to: number,
  ): readonly number[] {
    const filled = lists.filter((list) => list.length > 0);
    if (filled.length <= 1) return filled[0] ?? [];
    const marks = new Uint8Array(to + 1);
    this.work -= to >> 3;
    for (const list of filled) {
      this.work -= list.length;
      for (const position of list) marks[position] = 1;
    }
    return positionsIn(marks);
  }

  /** Where copies of a repeated element may start or end, in any number. */
  private reached(
    node: PatternNode,
    at: number,
    to: number,
  ): readonly number[] {
    const marks = new Uint8Array(to + 1);
    marks[at] = 1;
    this.work -= to >> 3;
    for (let start = at; start < to && this.work > 0; start++) {
      if (marks[start] === 0) continue;
      const ends = this.endsOf(node.kids[0]!, start, to);
      this.work -= ends.length;
      for (const end of ends) marks[end] = 1;
    }
    return positionsIn(marks);
  }

  /** Positions reachable after each kid of a sequence, or copy of a repeat. */
  private stages(
    node: PatternNode,
    at: number,
    to: number,
  ): Array<readonly number[]> {
    const stages: Array<readonly number[]> = [[at]];
    const repeat = node.kind === REPEAT;
    const count = repeat ? Math.min(node.max, to - at) : node.kids.length;
    for (let i = 0; i < count; i++) {
      const before = stages[i]!;
      if (before.length === 0 || this.work <= 0) {
        if (repeat) break;
        stages.push([]);
        continue;
      }
      const kid = repeat ? node.kids[0]! : node.kids[i]!;
      stages.push(this.endsFrom(kid, before, to));
    }
    return stages;
  }

  /** Those of the increasing `starts` from which `node` may end at `end`. */
  private startsTo(
    node: PatternNode,
    starts: readonly number[],
    end: number,
    to: number,
  ): readonly number[] {
    if (node.kind !== SPAN) {
      return starts.filter((start) => {
        const ends = this.endsOf(node, start, to);
        this.work -= ends.length >> 3;
        return ends.includes(end);
      });
    }
    let first = end;
    while (first > starts[0]! && this.accepts(first - 1, node.id)) first--;
    return starts.filter(
      (start) =>
        start >= first &&
        end - start >= node.shortest &&
        end - start <= node.longest,
    );
  }

  /** Lays `node` out from `at` to exactly `end`, which `endsOf` includes. */
  private fit(node: PatternNode, at: number, end: number, to: number): boolean {
    switch (node.kind) {
      case RUN:
        for (let i = 0; i < node.ids.length; i++) {
          if (!this.narrow(at + i, node.ids[i]!)) return false;
        }
        return true;
      case SPAN:
        for (let i = at; i < end; i++) {
          if (!this.narrow(i, node.id)) return false;
        }
        return true;
      case SEQUENCE:
      case REPEAT:
        return this.fitStages(node, at, end, to);
      case CHOICE: {
        const options = node.kids.filter((kid) =>
          this.endsOf(kid, at, to).includes(end),
        );
        return options.length > 0 && this.fit(this.oneOf(options), at, end, to);
      }
      case CAPTURE:
        this.captures[node.id] = at;
        return this.fit(node.kids[0]!, at, end, to);
      case REFERENCE: {
        const from = this.captures[node.id] ?? at;
        for (let i = at; i < end; i++) {
          if (!this.link(i, from + i - at)) return false;
        }
        return true;
      }
      default:
        this.conditions.push(node);
        this.places.push(at);
        return true;
    }
  }

  private fitStages(
    node: PatternNode,
    at: number,
    end: number,
    to: number,
  ): boolean {
    const repeat = node.kind === REPEAT;
    const places = [end];
    if (repeat && isFree(node, to - at)) {
      const reached = this.reached(node, at, to);
      while (places[0]! > at) {
        const before = reached.filter((place) => place < places[0]!);
        if (!this.precede(places, node.kids[0]!, before, to)) return false;
      }
    } else {
      const stages = this.stages(node, at, to);
      let last = stages.length - 1;
      if (repeat) {
        const counts: number[] = [];
        for (let i = node.min; i < stages.length; i++) {
          if (stages[i]!.includes(end)) counts.push(i);
        }
        if (counts.length === 0) return false;
        last = this.oneOf(counts);
      }
      for (let i = last - 1; i >= 0; i--) {
        const kid = repeat ? node.kids[0]! : node.kids[i]!;
        if (!this.precede(places, kid, stages[i]!, to)) return false;
      }
    }
    for (let i = 0; i + 1 < places.length; i++) {
      const kid = repeat ? node.kids[0]! : node.kids[i]!;
      if (!this.fit(kid, places[i]!, places[i + 1]!, to)) return false;
    }
    return true;
  }

  /** Puts before `places` one of the `starts` from which `node` leads there. */
  private precede(
    places: number[],
    node: PatternNode,
    starts: readonly number[],
    to: number,
  ): boolean {
    const options = this.startsTo(node, starts, places[0]!, to);
    if (options.length === 0) return false;
    places.unshift(
      this.packed
        ? options[this.random() < 0.5 ? 0 : options.length - 1]!
        : this.oneOf(options),
    );
    return true;
  }

  private oneOf<T>(options: readonly T[]): T {
    return options.length === 1
      ? options[0]!
      : options[Math.floor(this.random() * options.length)]!;
  }
}

/** Whether the number of copies never matters within `room` units. */
const isFree = (node: PatternNode, room: number): boolean =>
  node.min <= 1 && node.max >= room;

function positionsIn(marks: Uint8Array): readonly number[] {
  const positions: number[] = [];
  for (let i = 0; i < marks.length; i++) if (marks[i] === 1) positions.push(i);
  return positions;
}

export const canvas = new Canvas();
