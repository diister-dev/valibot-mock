/**
 * Strings matching regular expressions within length bounds.
 *
 * The pattern leaving the least freedom becomes a graph that knows which
 * lengths each of its parts can take (`pattern-graph.ts`), and everything else
 * the string must satisfy is a lookahead at its start. A draw picks a length,
 * then walks along the graph (`pattern-walk.ts`), choosing characters from
 * classes that the JavaScript engine itself decided (`pattern-chars.ts`).
 */
import {
  type AST,
  parseRegExpLiteral,
  visitRegExpAST,
} from "@eslint-community/regexpp";
import {
  AHEAD,
  END,
  GraphBuilder,
  isAnchored,
  type PatternNode,
  shortestOf,
  SPAN,
  SPLIT,
  START,
  UnsupportedPattern,
} from "./pattern-graph.ts";
import { Walker } from "./pattern-walk.ts";
import { fixedRandom, pickOne, type Random } from "./random.ts";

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
}

export interface StringPlan {
  /**
   * One candidate, or null when this draw missed. A returned string satisfies
   * all the constraints. `random` yields numbers in [0, 1) and is the only
   * source of entropy: the same sequence gives the same string.
   */
  draw(random: Random): string | null;
}

export type StringPlanResult = { plan: StringPlan } | { infeasible: string };

/** Longest string the engine agrees to build. */
const LONGEST = 1 << 16;
/** How far beyond the shortest length to look for one that fits. */
const SCANNED = 1 << 10;
/** How much further than usual a combination of constraints is looked for. */
const STRETCH = 64;
/** Share of the draws of a short unanchored pattern that get text around it. */
const PADDED = 1 / 4;
/** Lengths that suit at once, in a row, for the others to be trusted. */
const SURE = 4;
/**
 * What planning may cost, however hopeless the constraints: steps, and texts
 * the regexes themselves turn down. The latter are few because a single one
 * can take a backtracking regex long.
 */
const PLANNING_WORK = 50_000;
const REJECTIONS = 40;
/** Walks within one draw, for what is only checked on the result. */
const TRIES = 10;
/** Texts tried for the groups that backreferences repeat, and their length. */
const BINDINGS = 48;
const LONGEST_BINDING = 24;

const PLANS = new Map<string, StringPlanResult>();
const PLANS_LIMIT = 512;

const TOO_DEEP: StringPlanResult = {
  infeasible: "the pattern is unsupported: it nests too deeply",
};

/**
 * Prepares the drawing of strings under `constraints`, or tells why there is
 * none. Plans are cached; holding on to one still saves building its key.
 */
export function planString(constraints: StringConstraints): StringPlanResult {
  const { patterns, minLength, maxLength, softMaxLength } = constraints;
  const key = `${minLength} ${maxLength} ${softMaxLength} ${patterns.join(" ")}`;
  const cached = PLANS.get(key);
  if (cached) return cached;
  const result = build(constraints);
  // Less of the stack may be in use the next time.
  if (result === TOO_DEEP) return result;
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
    if (error instanceof RangeError) {
      return TOO_DEEP;
    }
    // The parser is older than the syntax the runtime accepts.
    if (error instanceof SyntaxError) {
      return { infeasible: "the pattern is unsupported: it cannot be parsed" };
    }
    throw error;
  }
}

interface Parsed {
  readonly alternatives: AST.Alternative[];
  readonly flags: string;
  /** The groups that backreferences repeat, the innermost first. */
  readonly groups: AST.CapturingGroup[];
  readonly shortest: number;
}

function parse(regex: RegExp): Parsed {
  const { alternatives } = parseRegExpLiteral(regex).pattern;
  const groups: AST.CapturingGroup[] = [];
  for (const alternative of alternatives) {
    visitRegExpAST(alternative, {
      onCapturingGroupLeave(group) {
        if (group.references.length > 0 && !isBanned(group)) groups.push(group);
      },
    });
  }
  const shortest = shortestOf(alternatives);
  return { alternatives, flags: regex.flags, groups, shortest };
}

/** Whether a part of a pattern is within a negative lookaround. */
function isBanned(part: AST.Node | null): boolean {
  if (part === null) return false;
  return (
    (part.type === "Assertion" && "negate" in part && part.negate) ||
    isBanned(part.parent)
  );
}

const anchors = ({ alternatives }: Parsed): number =>
  Number(isAnchored(alternatives, "start")) +
  Number(isAnchored(alternatives, "end"));

/** The graph of all the constraints. */
interface Layout {
  readonly builder: GraphBuilder;
  readonly walker: Walker;
  readonly start: PatternNode;
  /** What follows the conditions: the pattern that shapes the string. */
  readonly shape: PatternNode;
  /** Every walk satisfies the constraints. */
  readonly exact: boolean;
  /** Text could go on around the pattern. */
  readonly unanchored: boolean;
}

class Planner {
  private readonly min: number;
  private readonly max: number;
  private readonly soft: number;
  private readonly checks: readonly RegExp[];
  /** The first one shapes the string: that leaving the least freedom. */
  private readonly patterns: readonly Parsed[];
  /** Fewest characters that suit each pattern, and all of them side by side. */
  private readonly needed: number;
  private readonly apart: number;
  private rejections = 0;

  constructor(constraints: StringConstraints) {
    const { patterns, minLength, maxLength, softMaxLength } = constraints;
    this.min = minLength;
    this.max = maxLength ?? Number.POSITIVE_INFINITY;
    this.soft = softMaxLength;
    // `test` on a global or sticky regex moves its `lastIndex`.
    this.checks = patterns.map(
      ({ source, flags }) => new RegExp(source, flags.replace(/[gy]/g, "")),
    );
    this.patterns = patterns
      .map(parse)
      .sort((a, b) => anchors(b) - anchors(a) || b.shortest - a.shortest);
    const lengths = this.patterns.map(({ shortest }) => shortest);
    this.needed = Math.max(minLength, ...lengths);
    this.apart = lengths.reduce((sum, length) => sum + length, 0);
  }

  plan(): StringPlanResult {
    const { min, max, needed } = this;
    if (min > max) {
      return { infeasible: `minLength ${min} exceeds maxLength ${max}` };
    }
    if (needed > max) return this.tooLong(needed);
    if (needed > LONGEST) {
      return {
        infeasible: `strings of ${needed} characters are not supported, the longest is ${LONGEST}`,
      };
    }
    // A pattern that is not anchored is mostly drawn as if it were: free text
    // around it only helps when it is too short or always the same.
    const bare = this.patterns.length === 1 ? this.layOut(false) : null;
    const lengths = bare ? this.lengthsFrom(bare, min) : [];
    if (bare && lengths.length > 0 && !bare.unanchored) {
      return { plan: { draw: this.drawer(bare, lengths) } };
    }
    const wider = this.layOut(true);
    if (!bare || lengths.length === 0 || isConstant(bare.start)) {
      const all = this.lengthsFrom(wider, min);
      return all.length > 0
        ? { plan: { draw: this.drawer(wider, all) } }
        : this.explain(wider);
    }
    const draw = this.drawer(bare, lengths);
    const longer = this.lengthsFrom(wider, lengths.at(-1)! + 1).filter(
      (length) => length <= Math.min(max, this.soft),
    );
    if (longer.length === 0) return { plan: { draw } };
    const padded = this.drawer(wider, longer);
    return {
      plan: {
        draw: (random) => (random() < PADDED ? padded : draw)(random),
      },
    };
  }

  private tooLong(needed: number): StringPlanResult {
    return {
      infeasible: `the pattern needs at least ${needed} characters, maxLength is ${this.max}`,
    };
  }

  /** Why no length was found. */
  private explain({ start, shape, exact }: Layout): StringPlanResult {
    const { min, max } = this;
    if (shape.shortest > max) return this.tooLong(shape.shortest);
    if (exact && shape.longest >= 0 && shape.longest < min) {
      return {
        infeasible: `the pattern allows at most ${shape.longest} characters, minLength is ${min}`,
      };
    }
    // Lengths that suit each constraint, but not all of them together.
    for (let n = min; n <= Math.min(max, min + SCANNED); n++) {
      if (start.can(n)) return { plan: { draw: () => null } };
    }
    const bounds =
      max === Number.POSITIVE_INFINITY
        ? `at least ${min}`
        : min === max
          ? `exactly ${min}`
          : `${min} to ${max}`;
    return {
      infeasible: `no match of ${bounds} characters was found for the pattern`,
    };
  }

  /** Puts all the constraints in one graph, `fills` as for a pattern. */
  private layOut(fills: boolean): Layout {
    const builder = new GraphBuilder();
    // Conditions are not walked: only the shape has to be plain.
    let isPlain: boolean | undefined;
    const graphs = this.patterns.map((parsed) => {
      const graph =
        parsed.groups.length === 0
          ? builder.pattern(parsed.alternatives, parsed.flags, fills)
          : this.bindGroups(builder, parsed, fills);
      isPlain ??= builder.isPlain;
      return graph;
    });
    const [shape = builder.rest, ...conditions] = graphs;
    let start = shape;
    for (let node of conditions) {
      // The lookaheads at its own start are conditions like the others.
      for (; node.kind === START || node.kind === AHEAD; node = node.next) {
        if (node.kind === START) continue;
        start = builder.ahead(node.options[0]!, node.negate, start);
      }
      start = builder.ahead(node, false, start);
    }
    return {
      builder,
      walker: new Walker(start, isPlain),
      start,
      shape,
      exact: builder.exact && (builder.usual || conditions.length === 0),
      unanchored: builder.unanchored,
    };
  }

  /**
   * One variant of a pattern for each of some texts that the groups repeated
   * by its backreferences may have: these are then ordinary text.
   */
  private bindGroups(
    builder: GraphBuilder,
    { alternatives, flags, groups }: Parsed,
    fills: boolean,
  ): PatternNode {
    const random = fixedRandom();
    const variants = new Map<string, PatternNode>();
    for (let i = 0; i < BINDINGS; i++) {
      const bindings = new Map<AST.CapturingGroup, string>();
      builder.bindings = bindings;
      for (const group of groups) {
        const { alternatives } = group;
        const start = builder.alternatives(alternatives, builder.end, flags);
        const lengths: number[] = [];
        for (let n = 0; n <= LONGEST_BINDING; n++) {
          if (start.can(n)) lengths.push(n);
        }
        const length = lengths[i % lengths.length];
        const text =
          length === undefined ? "" : new Walker(start).draw(length, random);
        bindings.set(group, text ?? "");
      }
      const key = JSON.stringify([...bindings.values()]);
      if (!variants.has(key)) {
        variants.set(key, builder.pattern(alternatives, flags, fills));
      }
    }
    const all = [...variants.values()];
    const usual = Math.max(this.soft, this.needed);
    const short = all.filter(({ shortest }) => shortest <= usual);
    return builder.split(short.length > 0 ? short : all);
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

  /**
   * Lengths to draw, from the first ones that suit all the constraints
   * together: each may allow lengths that the others leave no room for.
   */
  private lengthsFrom(layout: Layout, from: number): number[] {
    const furthest = Math.max(this.soft, from, this.apart) + STRETCH;
    for (let next = from; next <= furthest; ) {
      const lengths = this.windowFrom(layout, next);
      if (lengths.length === 0) break;
      const kept = this.rehearse(layout, lengths);
      if (kept.length > 0) return kept;
      // Longer texts are for walks that find no way. Where it is the regexes
      // that refuse them, they may only take ever longer to do so.
      if (this.isSpent(layout) || this.rejections > 0) break;
      next = lengths.at(-1)! + 1;
    }
    return [];
  }

  /**
   * Lengths that suit each constraint, up to the soft maximum when it allows
   * any. Every branch has its own: `[a-f\d]{32}|[a-f\d]{64}` should yield both.
   */
  private windowFrom(
    { builder, start, shape }: Layout,
    from: number,
  ): number[] {
    const lengths = new Set<number>();
    const { room } = builder;
    const furthest = Math.min(
      this.max,
      Math.max(from, this.needed) + Math.min(room, SCANNED),
      start.longest,
    );
    for (const branch of branchesOf(shape)) {
      const last = Math.min(furthest, branch.longest);
      let cap: number | undefined;
      // From the shortest, for each to rest on what is known of shorter ones.
      for (let n = start.shortest; n <= (cap ?? last); n++) {
        builder.prepare(start, n - start.shortest);
        if (!start.can(n) || !branch.can(n) || n < from) continue;
        cap ??= Math.min(this.cap(n), n + room);
        lengths.add(n);
      }
    }
    return [...lengths].sort((a, b) => a - b);
  }

  /** The lengths for which a few draws ahead, always the same ones, succeed. */
  private rehearse(layout: Layout, lengths: readonly number[]): number[] {
    const random = fixedRandom();
    const kept: number[] = [];
    for (const [i, length] of lengths.entries()) {
      if (kept.length === SURE && i === SURE) return [...lengths];
      if (this.isSpent(layout)) break;
      if (this.attempt(layout, length, random) !== null) kept.push(length);
    }
    return kept;
  }

  private isSpent({ walker }: Layout): boolean {
    return walker.spent > PLANNING_WORK || this.rejections > REJECTIONS;
  }

  private attempt(
    { walker, exact }: Layout,
    length: number,
    random: Random,
  ): string | null {
    let rejected: string | null = null;
    for (let i = 0; i < TRIES; i++) {
      const text = walker.draw(length, random);
      if (text === null && walker.isThorough) return null;
      if (text === null || text === rejected) continue;
      if (exact || this.checks.every((check) => check.test(text))) {
        return text;
      }
      rejected = text;
      this.rejections++;
    }
    return null;
  }

  private drawer(layout: Layout, lengths: readonly number[]) {
    return (random: Random): string | null =>
      this.attempt(layout, pickOne(random, lengths), random);
  }
}

/** The ways a pattern may start, one a branch when it has several. */
function branchesOf(node: PatternNode): PatternNode[] {
  if (node.kind === START || node.kind === AHEAD) return branchesOf(node.next);
  return node.kind === SPLIT ? node.options.flatMap(branchesOf) : [node];
}

function isConstant(start: PatternNode): boolean {
  let node = start;
  while (node.kind !== END) {
    const isFixed = node.min === node.max && node.chars.table.length === 1;
    if (node.kind === SPLIT || (node.kind === SPAN && !isFixed)) return false;
    node = node.next;
  }
  return true;
}
