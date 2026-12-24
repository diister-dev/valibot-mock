/**
 * Strings matching regular expressions within length bounds.
 *
 * A pattern is compiled once into nodes that know every length they can take
 * (`pattern-compile.ts`, `pattern-nodes.ts`), so a draw first picks a length
 * that is reachable and then divides it: no draw is lost on length. Everything
 * else the string must satisfy (lookarounds, further patterns, prefixes) is
 * merged into the same positions before any character is chosen
 * (`pattern-draw.ts`), and characters come from classes the JavaScript engine
 * itself decided (`pattern-chars.ts`).
 */
import { CharTable } from "./pattern-chars.ts";
import {
  type Analysis,
  analyze,
  Compiler,
  FILL,
  OPEN,
} from "./pattern-compile.ts";
import { canvas, type Drawing } from "./pattern-draw.ts";
import {
  clip,
  intersect,
  type Lengths,
  NEVER,
  pick,
  union,
  UnsupportedPattern,
} from "./pattern-lengths.ts";
import {
  AHEAD,
  CAPTURE,
  CHOICE,
  isZeroWidth,
  NodeBuilder,
  type PatternNode,
  RUN,
  SEQUENCE,
  SPAN,
} from "./pattern-nodes.ts";

export interface StringConstraints {
  /** Every one must match. */
  patterns: readonly RegExp[];
  minLength: number;
  /** `undefined`: no explicit maximum. */
  maxLength: number | undefined;
  /**
   * Cap on free repetition, so that values stay short. Exceeded only when the
   * pattern or `minLength` needs more, and applied under a larger `maxLength`.
   */
  softMaxLength: number;
  startsWith?: string;
  endsWith?: string;
  includes?: readonly string[];
}

export interface StringPlan {
  /**
   * One candidate, or null when this draw missed. A returned string satisfies
   * all the constraints. `random` yields numbers in [0, 1) and is the only
   * source of entropy: the same sequence gives the same string.
   */
  draw(random: () => number): string | null;
}

export type StringPlanResult = { plan: StringPlan } | { infeasible: string };

/** Longest string the engine agrees to build. */
const LONGEST = 1 << 20;
/** Branches needing up to this much are drawn even beyond the soft maximum. */
const LONG_BRANCH = 2048;
/** Tries within one draw; each later one works harder than the first. */
const TRIES = 4;
/** Rehearsal draws, in total and per length. */
const REHEARSALS = 48;
const REHEARSALS_PER_LENGTH = 6;
/** Beyond this many possible lengths, they are not tried one by one. */
const REHEARSED_LENGTHS = 64;

const PLANS = new Map<string, StringPlanResult>();
const PLANS_LIMIT = 512;

/**
 * Prepares the drawing of strings under `constraints`, or tells why there is
 * none. Plans are cached; holding on to one still saves building its key.
 */
export function planString(constraints: StringConstraints): StringPlanResult {
  const key = JSON.stringify([
    constraints.patterns.map((regex) => [regex.source, regex.flags]),
    String(constraints.minLength),
    String(constraints.maxLength),
    String(constraints.softMaxLength),
    constraints.startsWith ?? "",
    constraints.endsWith ?? "",
    constraints.includes ?? [],
  ]);
  const cached = PLANS.get(key);
  if (cached) return cached;
  const result = build(constraints);
  if (PLANS.size >= PLANS_LIMIT) PLANS.delete(PLANS.keys().next().value!);
  PLANS.set(key, result);
  return result;
}

function build(constraints: StringConstraints): StringPlanResult {
  try {
    return new Planner(constraints).plan();
  } catch (error) {
    if (error instanceof UnsupportedPattern) {
      return { infeasible: `the pattern is unsupported: ${error.message}` };
    }
    // The stack ran out on a deeply nested pattern, or the parser is older
    // than the syntax the runtime accepts.
    if (error instanceof RangeError || error instanceof SyntaxError) {
      return { infeasible: "the pattern is unsupported: it cannot be parsed" };
    }
    throw error;
  }
}

interface Layout extends Drawing {
  /** Total lengths to draw from. */
  lengths: Lengths;
  /** Longest length looked at. */
  limit: number;
  exact: boolean;
  /** Index in `patterns` of the first literal. */
  literals: number;
  unanchored: boolean;
}

class Planner {
  private readonly min: number;
  private readonly max: number;
  private readonly soft: number;
  private readonly startsWith: string;
  private readonly endsWith: string;
  private readonly includes: readonly string[];
  private readonly analyses: Analysis[];
  private readonly checks: RegExp[];

  constructor(constraints: StringConstraints) {
    this.min = Math.max(0, Math.ceil(constraints.minLength || 0));
    this.max = Math.floor(constraints.maxLength ?? Number.POSITIVE_INFINITY);
    this.soft = Math.max(0, Math.floor(constraints.softMaxLength));
    this.startsWith = constraints.startsWith ?? "";
    this.endsWith = constraints.endsWith ?? "";
    this.includes = (constraints.includes ?? []).filter((text) => text !== "");
    // The first pattern shapes the string and the others are merged into it,
    // which works best when the first is the one leaving the least freedom.
    this.analyses = constraints.patterns
      .map(analyze)
      .sort((a, b) => anchors(b) - anchors(a) || b.min - a.min);
    // `test` on a global or sticky regex moves its `lastIndex`.
    this.checks = constraints.patterns.map(
      ({ source, flags }) => new RegExp(source, flags.replace(/[gy]/g, "")),
    );
  }

  plan(): StringPlanResult {
    const { min, max } = this;
    if (min > max) {
      return { infeasible: `minLength ${min} exceeds maxLength ${max}` };
    }
    if (max < 0 || Number.isNaN(max)) {
      return { infeasible: `maxLength is ${max}` };
    }
    let shortest = 0;
    for (const analysis of this.analyses) {
      shortest = Math.max(shortest, analysis.min);
    }
    if (shortest > max) return this.tooLong("the pattern", shortest);
    for (const text of [this.startsWith, this.endsWith, ...this.includes]) {
      if (text.length > max) {
        return this.tooLong(JSON.stringify(text), text.length);
      }
      shortest = Math.max(shortest, text.length);
    }
    if (Math.max(shortest, min) > LONGEST) {
      return {
        infeasible: `strings of ${Math.max(shortest, min)} characters are not supported, the longest is ${LONGEST}`,
      };
    }

    const needed = Math.max(this.soft, min, shortest, this.longestBranch());
    const layout = this.layOut(this.cap(needed), Math.min(max, LONGEST));
    if (layout) return { plan: this.finish(layout) };
    return this.explain(Math.min(LONGEST, needed));
  }

  /**
   * The longest string to draw when `shortest` is the shortest possible. Once
   * the soft maximum has to give way, an explicit maximum of the same order is
   * the range asked for; a much larger one is a mere safeguard.
   */
  private cap(shortest: number): number {
    if (shortest < this.soft) return Math.min(this.max, this.soft);
    return this.max <= 2 * shortest ? this.max : shortest;
  }

  private tooLong(what: string, needed: number): StringPlanResult {
    return {
      infeasible: `${what} needs at least ${needed} characters, maxLength is ${this.max}`,
    };
  }

  /** Why no length fits, once none was found. */
  private explain(from: number): StringPlanResult {
    const { min, max } = this;
    const longer =
      max < LONGEST
        ? this.reachable(0, from, Math.min(LONGEST, 1 << 16))
        : null;
    const shortest = longer?.[0];
    if (shortest === undefined && max < LONGEST) {
      return { infeasible: "no length satisfies all the constraints" };
    }
    if (shortest !== undefined && shortest > max) {
      return this.tooLong("the pattern", shortest);
    }
    const longest = this.longest();
    if (longest !== null && longest < min) {
      return {
        infeasible: `the pattern allows at most ${longest} characters, minLength is ${min}`,
      };
    }
    const bounds =
      max === Number.POSITIVE_INFINITY
        ? `at least ${min}`
        : min === max
          ? `exactly ${min}`
          : `${min} to ${max}`;
    return { infeasible: `the pattern has no match of ${bounds} characters` };
  }

  /** The longest match, or null when it is unbounded or too long to tell. */
  private longest(): number | null {
    for (const analysis of this.analyses) {
      if (anchors(analysis) < 2 || analysis.max > LONGEST) continue;
      const { patterns } = this.compile(analysis.max, FILL);
      return this.common(patterns, 0, analysis.max).at(-1) ?? null;
    }
    return null;
  }

  /** The lengths reachable from `min` on, looking no further than `most`. */
  private reachable(min: number, from: number, most: number): Lengths | null {
    for (let limit = from; ; limit = widened(limit, from, most)) {
      const { patterns } = this.compile(limit, FILL);
      const lengths = this.common(patterns, min, limit);
      if (lengths.length > 0) return lengths;
      if (limit >= most) return null;
    }
  }

  /**
   * Shortest length of the longest top-level branch: `[a-f\d]{32}|[a-f\d]{64}`
   * should yield both, although only the first is within most soft maximums.
   */
  private longestBranch(): number {
    const visit = (alternatives: Analysis["alternatives"]): number => {
      let longest = 0;
      for (const branch of alternatives) {
        const widths = this.analyses[0]!.widths;
        const parts = branch.elements.filter(
          (element) => widths.get(element)!.max > 0,
        );
        const only = parts.length === 1 ? parts[0]! : null;
        const length =
          only?.type === "Group" || only?.type === "CapturingGroup"
            ? visit(only.alternatives)
            : widths.get(branch)!.min;
        if (length <= LONG_BRANCH && length > longest) longest = length;
      }
      return longest;
    };
    return this.analyses.length > 0 ? visit(this.analyses[0]!.alternatives) : 0;
  }

  /** The first layout with a length in bounds, looking further if needed. */
  private layOut(from: number, most: number): Layout | null {
    const alone =
      this.analyses.length === 1 &&
      this.startsWith === "" &&
      this.endsWith === "" &&
      this.includes.length === 0;
    for (let limit = from; ; limit = widened(limit, from, most)) {
      const fallbacks: Layout[] = [];
      // A pattern that is not anchored is best drawn as if it were: free text
      // around it only helps when it is too short or always the same.
      for (const sides of alone ? [OPEN, FILL] : [FILL]) {
        const layout = this.compile(limit, sides);
        layout.lengths = this.window(layout);
        if (layout.lengths.length > 0) {
          if (this.rehearse(layout) && !(sides === OPEN && isConstant(layout)))
            return layout;
          fallbacks.push(layout);
        }
        if (!layout.unanchored) break;
      }
      // Free text may have to be more than alphanumeric. And merging works on
      // fixed positions, which a few patterns defeat; what it would have
      // imposed may still hold by chance.
      for (const merges of [true, false]) {
        for (const layout of fallbacks) {
          layout.chars.loosen();
          layout.merges = merges;
          if (this.rehearse(layout)) return layout;
        }
      }
      const last = fallbacks.pop();
      if (last) {
        last.merges = true;
        return last;
      }
      if (limit >= most) return null;
    }
  }

  private compile(limit: number, sides: typeof OPEN | typeof FILL): Layout {
    const chars = new CharTable();
    const nodes = new NodeBuilder(limit);
    const compiler = new Compiler(chars, nodes);
    const patterns = this.analyses.map((a) => compiler.compile(a, sides));
    const free = () => compiler.filler();
    if (patterns.length === 0) patterns.push(free());
    const literals = patterns.length;
    // Classes that match by code point meet pairs whole, others unit by unit.
    const units = !this.analyses.some(({ regex }) => /[uv]/.test(regex.flags));
    const text = (value: string) => {
      const parts = units ? value.split("") : [...value];
      return nodes.sequence(
        parts.map((c) => nodes.char(chars.literal(c, ""), c.length)),
      );
    };
    if (this.startsWith !== "") {
      patterns.push(nodes.sequence([text(this.startsWith), free()]));
    }
    if (this.endsWith !== "") {
      patterns.push(nodes.sequence([free(), text(this.endsWith)]));
    }
    for (const part of this.includes) {
      patterns.push(nodes.sequence([free(), text(part), free()]));
    }
    chars.seal();
    for (const pattern of patterns) dropIdleLookaheads(pattern, chars);
    return {
      chars,
      patterns,
      references: compiler.references,
      lengths: NEVER,
      limit,
      exact: compiler.exact && patterns.length === 1,
      merges: patterns.length > 1 || nodes.conditions > 0,
      literals: literals % patterns.length,
      unanchored: compiler.unanchored,
    };
  }

  private common(
    patterns: readonly PatternNode[],
    min: number,
    limit: number,
  ): Lengths {
    let lengths: Lengths = min <= limit ? [min, limit] : NEVER;
    for (const pattern of patterns) {
      lengths = intersect(lengths, pattern.lengths);
    }
    return lengths;
  }

  /** Lengths to draw: per branch, up to the soft maximum when it allows it. */
  private window(layout: Layout): Lengths {
    const { limit, patterns } = layout;
    const allowed = this.common(patterns, this.min, limit);
    if (allowed.length === 0) return NEVER;
    const windows: Lengths[] = [];
    const visit = (node: PatternNode): void => {
      if (node.kind === CHOICE || node.kind === CAPTURE) {
        node.kids.forEach(visit);
        return;
      }
      const lengths = intersect(node.lengths, allowed);
      if (lengths.length === 0) return;
      const shortest = lengths[0]!;
      windows.push(clip(lengths, shortest, this.cap(shortest)));
    };
    visit(patterns[0]!);
    return intersect(union(windows), allowed);
  }

  /**
   * Draws a few strings ahead, always the same ones, to learn which lengths
   * are too short for all the constraints at once. Returns whether any draw
   * succeeded.
   */
  private rehearse(layout: Layout): boolean {
    if (layout.exact) return true;
    const random = rehearsalRandom();
    let left = REHEARSALS;
    for (const length of members(layout.lengths)) {
      for (let i = 0; i < REHEARSALS_PER_LENGTH; i++) {
        if (left-- === 0) return false;
        if (this.attempt(layout, length, random, i % TRIES, false) === null) {
          continue;
        }
        layout.lengths = clip(layout.lengths, length, layout.limit);
        return true;
      }
    }
    return false;
  }

  private attempt(
    layout: Layout,
    length: number,
    random: () => number,
    round: number,
    searchFirst: boolean,
  ): string | null {
    const text = canvas.draw(
      layout,
      length,
      random,
      searchFirst || round > 0,
      round <= 1 ? layout.literals : 0,
    );
    return text === null || layout.exact || this.accepts(text) ? text : null;
  }

  private accepts(text: string): boolean {
    if (text.length < this.min || text.length > this.max) return false;
    for (const check of this.checks) {
      if (!check.test(text)) return false;
    }
    if (!text.startsWith(this.startsWith)) return false;
    if (!text.endsWith(this.endsWith)) return false;
    for (const part of this.includes) {
      if (!text.includes(part)) return false;
    }
    return true;
  }

  private finish(layout: Layout): StringPlan {
    const { chars } = layout;
    if (layout.exact) {
      const { lengths } = layout;
      return {
        draw: (random) =>
          canvas.draw(layout, pick(lengths, random), random, false, 0),
      };
    }
    // Merging into freely drawn text is quicker, unless it mostly fails.
    const searchFirst = layout.merges && this.hits(layout, false) < 4;
    if (searchFirst && this.hits(layout, true) < 9) {
      layout.lengths = this.feasible(layout);
    }
    const { lengths } = layout;
    return {
      draw: (random) => {
        chars.trim();
        for (let round = 0; round < TRIES; round++) {
          const length = pick(lengths, random);
          const text = this.attempt(layout, length, random, round, searchFirst);
          if (text !== null) return text;
        }
        return null;
      },
    };
  }

  /** How many of 12 rehearsals succeed at the first try. */
  private hits(layout: Layout, searchFirst: boolean): number {
    const random = rehearsalRandom();
    let hits = 0;
    for (let i = 0; i < 12; i++) {
      const length = pick(layout.lengths, random);
      if (this.attempt(layout, length, random, 0, searchFirst) !== null) hits++;
    }
    return hits;
  }

  /** The lengths for which a rehearsal succeeds, or all if none does. */
  private feasible(layout: Layout): Lengths {
    const random = rehearsalRandom();
    const kept: Lengths[] = [];
    let left = REHEARSED_LENGTHS;
    for (const length of members(layout.lengths)) {
      if (left-- === 0) return layout.lengths;
      for (let round = 0; round < REHEARSALS_PER_LENGTH; round++) {
        const text = this.attempt(layout, length, random, round % TRIES, true);
        if (text === null) continue;
        kept.push([length, length]);
        break;
      }
    }
    return kept.length > 0 ? union(kept) : layout.lengths;
  }
}

/** Slowly first: the next reachable length is often only a few units away. */
const widened = (limit: number, from: number, most: number): number =>
  Math.min(most, limit + 64 + 2 * (limit - from));

/** How many sides of a pattern are anchored in all its branches. */
function anchors({ alternatives }: Analysis): number {
  const all = (at: 0 | -1, kind: string) =>
    alternatives.every(({ elements }) => {
      const element = elements.at(at);
      return element?.type === "Assertion" && element.kind === kind;
    });
  return Number(all(0, "start")) + Number(all(-1, "end"));
}

function isConstant({ patterns, chars, lengths }: Layout): boolean {
  if (lengths.length === 2 && lengths[1] === 0) return true;
  const node = patterns[0]!;
  return (
    node.kind === RUN &&
    node.ids.every((id) => id < 0 || chars.tables[id]!.length === 1)
  );
}

/**
 * `^(?=.{1,253}$)…` only bounds the length, which is already accounted for:
 * merging it would narrow every character to itself.
 */
function dropIdleLookaheads(pattern: PatternNode, chars: CharTable): void {
  if (pattern.kind === CHOICE) {
    for (const kid of pattern.kids) dropIdleLookaheads(kid, chars);
  }
  if (pattern.kind !== SEQUENCE) return;
  while (pattern.kids.length > 0 && isZeroWidth(pattern.kids[0]!)) {
    const [first] = pattern.kids;
    if (first!.kind !== AHEAD) return;
    const body = first!.kids[0]!;
    const parts = body.kind === SEQUENCE ? body.kids : [body];
    const idle = parts.every(
      (part) =>
        part.kind === SPAN &&
        chars.classes.every((known) =>
          known.members.every((c) => chars.accepts(part.id, c)),
        ),
    );
    if (!idle) return;
    pattern.kids = pattern.kids.slice(1);
    pattern.after = pattern.after.slice(1);
    pattern.flexible = pattern.flexible.slice(1);
  }
}

function* members(lengths: Lengths): Generator<number> {
  for (let i = 0; i < lengths.length; i += 2) {
    for (let n = lengths[i]!; n <= lengths[i + 1]!; n++) yield n;
  }
}

/** A fixed sequence, so that a plan does not depend on when it is made. */
function rehearsalRandom(): () => number {
  let state = 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
