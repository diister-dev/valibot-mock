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
import { canvas, type Drawing, FREE, PACKED, SEARCH } from "./pattern-draw.ts";
import {
  clip,
  contains,
  fromPredicate,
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
/** How much further than usual a combination of constraints is looked for. */
const STRETCH = 64;
/** Lengths tried one by one then, and where the search goes on after that. */
const NEAR = 12;
const SPREAD = [0.9, 0.7, 0.5];
/** Tries within one draw; each later one works harder than the first. */
const TRIES = 4;
/** Share of the draws of a short unanchored pattern that get text around it. */
const PADDED = 1 / 4;
/** Rehearsal draws per length. */
const REHEARSALS = 6;
/** Lengths that suit at once, in a row, for the others to be trusted. */
const SURE = 4;
/**
 * What planning may cost, however hopeless the constraints: misses for one
 * layout, search steps, and strings the regexes themselves turn down. The
 * last ones are few because a single one can take a backtracking regex long.
 */
const MISSES = 48;
const PLANNING_WORK = 200_000;
const REJECTIONS = 30;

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
  /** Whether merging into freely drawn text mostly fails. */
  searches: boolean;
  /** Index in `patterns` of the first literal. */
  literals: number;
  sides: typeof OPEN | typeof FILL;
  /** Text could go on around the pattern. */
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
  private budget = canvas.spent + PLANNING_WORK;
  /** Whether some matches were left out, so that finding none proves nothing. */
  private partial = false;
  /** Merged strings that a regex did not match after all. */
  private rejections = 0;
  /** The last of them: some patterns allow few strings, and matching is slow. */
  private rejected: string | null = null;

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
    const layout = this.layOut(this.cap(needed));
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
    const { min, max, partial } = this;
    const longer =
      max < LONGEST
        ? this.reachable(0, from, Math.min(LONGEST, 1 << 16))
        : null;
    const shortest = longer?.[0];
    if (shortest === undefined && max < LONGEST) {
      return {
        infeasible: partial
          ? "no length satisfying all the constraints was found"
          : "no length satisfies all the constraints",
      };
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
    return {
      infeasible: partial
        ? `no match of ${bounds} characters was found for the pattern`
        : `the pattern has no match of ${bounds} characters`,
    };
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
  private layOut(from: number): Layout | null {
    const most = Math.min(this.max, LONGEST);
    const alone =
      this.analyses.length === 1 &&
      this.startsWith === "" &&
      this.endsWith === "" &&
      this.includes.length === 0;
    for (let limit = from; ; limit = widened(limit, from, most)) {
      const failed: Layout[] = [];
      // A pattern that is not anchored is mostly drawn as if it were: free
      // text around it only helps when it is too short or always the same.
      for (const sides of alone ? [OPEN, FILL] : [FILL]) {
        const layout = this.compile(limit, sides);
        layout.lengths = this.window(layout);
        if (layout.lengths.length > 0) {
          if (this.rehearse(layout) && !(sides === OPEN && isConstant(layout)))
            return layout;
          failed.push(layout);
        }
        if (!layout.unanchored) break;
      }
      if (failed.length > 0) return this.insist(failed, limit, most);
      if (limit >= most) return null;
    }
  }

  /** Finds what makes one of the layouts work, or settles for the last one. */
  private insist(
    failed: readonly Layout[],
    limit: number,
    most: number,
  ): Layout {
    const last = failed[failed.length - 1]!;
    // Free text may have to be more than alphanumeric.
    for (const layout of failed) {
      layout.chars.loosen();
      if (layout.unanchored && this.rehearse(layout)) return layout;
    }
    const longer = last.merges ? this.stretch(last, limit, most) : null;
    if (longer) return longer;
    // Merging works on fixed positions, which a few patterns defeat; what it
    // would have imposed may still hold by chance.
    for (const layout of failed) {
      layout.merges = false;
      if (this.rehearse(layout)) return layout;
    }
    last.merges = true;
    return last;
  }

  /**
   * The lengths tried suit each constraint, but all of them together may need
   * more: `^\w{20}(-\w+)?$` ending with `-abc`. The next few are tried one by
   * one, then some up to where everything fits side by side; as room is mostly
   * all that lacks, the shortest one that suits is then found by halving.
   */
  private stretch(tried: Layout, limit: number, most: number): Layout | null {
    const apart = this.shortest().reduce((sum, length) => sum + length, 0);
    const layout = this.recompile(
      Math.min(most, limit + Math.max(STRETCH, apart)),
    );
    if (!layout) return null;
    layout.searches = true;
    const all = this.common(layout.patterns, this.min, layout.limit);
    const longer = [...members(all)].filter((n) => !contains(tried.lengths, n));
    const random = rehearsalRandom();
    const suits = (length: number) =>
      [1, 2].some(
        (round) =>
          !this.exhausted() &&
          this.attempt(layout, length, random, round) !== null,
      );
    const near = Math.min(NEAR, longer.length);
    let high = longer.slice(0, near).findIndex(suits);
    if (high < 0) {
      const found = [apart, ...SPREAD.map((share) => share * layout.limit)]
        .map((length) => longer.findIndex((n) => n >= length))
        .find((at) => at >= near && suits(longer[at]!));
      if (found === undefined) return null;
      high = found;
      for (let low = near; low < high; ) {
        const middle = (low + high) >> 1;
        if (suits(longer[middle]!)) high = middle;
        else low = middle + 1;
      }
    }
    const shortest = longer[high]!;
    layout.lengths = clip(all, shortest, this.cap(shortest));
    return layout;
  }

  private exhausted(): boolean {
    return canvas.spent > this.budget || this.rejections > REJECTIONS;
  }

  /** The shortest string each constraint allows on its own. */
  private shortest(): number[] {
    return [
      ...this.analyses.map((analysis) => analysis.min),
      ...[this.startsWith, this.endsWith, ...this.includes].map(
        (text) => text.length,
      ),
    ];
  }

  /** Another layout for a pattern that has one, which may be too much. */
  private recompile(limit: number): Layout | null {
    try {
      return this.compile(limit, FILL);
    } catch (error) {
      if (error instanceof UnsupportedPattern) return null;
      throw error;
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
    this.partial ||= compiler.partial;
    for (const pattern of patterns) dropIdleLookaheads(pattern, chars);
    return {
      chars,
      patterns,
      references: compiler.references,
      lengths: NEVER,
      limit,
      exact: compiler.exact && patterns.length === 1,
      merges: patterns.length > 1 || nodes.conditions > 0,
      searches: false,
      literals: literals % patterns.length,
      sides,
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
   * Draws a few strings ahead, always the same ones, and leaves out the
   * lengths for which the constraints do not hold together. Returns whether
   * any does.
   */
  private rehearse(layout: Layout): boolean {
    if (layout.exact) return true;
    const random = rehearsalRandom();
    const kept: number[] = [];
    let last = -1;
    let misses = 0;
    let direct = 0;
    for (const length of members(layout.lengths)) {
      if (misses === 0 && kept.length === SURE) break;
      if (kept.length === 0 && misses >= MISSES) break;
      if (this.exhausted()) break;
      last = length;
      for (let i = 0; i < REHEARSALS; i++) {
        if (this.attempt(layout, length, random, i % TRIES) !== null) {
          kept.push(length);
          if (i === 0) direct++;
          break;
        }
        misses++;
      }
    }
    if (kept.length === 0) return false;
    // Those that were not tried get the benefit of the doubt.
    const { lengths, limit } = layout;
    layout.lengths = fromPredicate(
      limit,
      (n) => contains(lengths, n) && (n > last || kept.includes(n)),
    );
    layout.searches = layout.merges && 2 * direct < kept.length;
    return true;
  }

  private attempt(
    layout: Layout,
    length: number,
    random: () => number,
    round: number,
  ): string | null {
    const text = canvas.draw(
      layout,
      length,
      random,
      round > 1 ? PACKED : layout.searches || round > 0 ? SEARCH : FREE,
      round <= 1 ? layout.literals : 0,
    );
    return text === null || layout.exact || this.accepts(text) ? text : null;
  }

  private accepts(text: string): boolean {
    if (text.length < this.min || text.length > this.max) return false;
    if (text === this.rejected) return false;
    for (const check of this.checks) {
      if (!check.test(text)) {
        this.rejections++;
        this.rejected = text;
        return false;
      }
    }
    if (!text.startsWith(this.startsWith)) return false;
    if (!text.endsWith(this.endsWith)) return false;
    for (const part of this.includes) {
      if (!text.includes(part)) return false;
    }
    return true;
  }

  private finish(layout: Layout): StringPlan {
    const draw = this.drawer(layout);
    // One digit is all that `/\d/` describes, yet hardly all that is meant.
    const { lengths, limit } = layout;
    const longest = lengths[lengths.length - 1]!;
    const most = Math.min(this.max, this.soft);
    if (!layout.unanchored || layout.sides === FILL || longest >= most) {
      return { draw };
    }
    let padded: ((random: () => number) => string | null) | undefined;
    const pad = () => {
      // Drawing has gone on since the plan was made, and must not weigh in.
      this.budget = canvas.spent + PLANNING_WORK;
      this.rejections = 0;
      const wider = this.recompile(Math.max(limit, most));
      if (!wider) return draw;
      const all = this.common(wider.patterns, this.min, wider.limit);
      wider.lengths = clip(all, longest + 1, most);
      return wider.lengths.length > 0 && this.rehearse(wider)
        ? this.drawer(wider)
        : draw;
    };
    return {
      draw: (random) =>
        random() < PADDED ? (padded ??= pad())(random) : draw(random),
    };
  }

  private drawer(layout: Layout): (random: () => number) => string | null {
    const { chars, lengths } = layout;
    if (layout.exact) {
      return (random) =>
        canvas.draw(layout, pick(lengths, random), random, FREE, 0);
    }
    return (random) => {
      chars.trim();
      for (let round = 0; round < TRIES; round++) {
        const length = pick(lengths, random);
        const text = this.attempt(layout, length, random, round);
        if (text !== null) return text;
      }
      return null;
    };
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
