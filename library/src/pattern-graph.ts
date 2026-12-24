/**
 * Patterns as graphs to walk along: each node holds what comes next and knows
 * which lengths the rest of the pattern can take, so that a walk of a given
 * length never takes a way that is too short or too long.
 */
import { type AST, visitRegExpAST } from "@eslint-community/regexpp";
import { ANY, type CharClass, classesOf, literalOf } from "./pattern-chars.ts";

/**
 * The pattern is outside what the engine handles. It never leaves the engine:
 * `planString` turns it into an `infeasible` reason.
 */
export class UnsupportedPattern extends Error {}

/** The text ends here. */
export const END = 0;
/** What must not follow has been found. */
export const FOUND = 1;
/** Characters of one class, `min` to `max` of them. */
export const SPAN = 2;
/** One of `options`. */
export const SPLIT = 3;
/** Zero-width `^`. */
export const START = 4;
/** Zero-width `$`. */
export const FINISH = 5;
/**
 * Zero-width: what follows matches `options[0]` up to the end of the text or,
 * with `negate`, must not get from there to a FOUND.
 */
export const AHEAD = 6;
/** Zero-width: the text so far matches `behind`. */
export const BEHIND = 7;
/** Zero-width `\b`, or `\B` with `negate`; `options` are a word and no word. */
export const BOUNDARY = 8;

/** One class for all kinds keeps property access monomorphic while walking. */
export class PatternNode {
  readonly kind: number;
  /** Unique within a graph. */
  readonly index: number;
  /** Itself for the kinds nothing follows. */
  readonly next: PatternNode;
  options: readonly PatternNode[] = [];
  chars: CharClass = ANY;
  min = 0;
  max = 0;
  negate = false;
  behind: RegExp | null = null;
  /** Fewest and most units from here on. */
  shortest = 0;
  longest = 0;
  /** Whether all numbers of units from the fewest to the most will do. */
  isDense = true;
  /** Decisions about lengths left from here on, to share the length fairly. */
  flexible = 0;
  // What is worked out about each number of units, from the fewest on.
  /** Whether some option of a SPLIT leads to the end, and which ones do. */
  private readonly known: boolean[] = [];
  private readonly viable: (readonly PatternNode[] | undefined)[] = [];
  /** How many of `n`, `n - width`… units what follows a SPAN can take. */
  private readonly sums: number[] = [];
  private readonly budget: Budget;

  constructor(kind: number, index: number, budget: Budget, next?: PatternNode) {
    this.kind = kind;
    this.index = index;
    this.budget = budget;
    this.next = next ?? this;
    if (next) this.measure(next, 0, 0);
    if (kind === FINISH) this.longest = 0;
    if (kind === FOUND) this.longest = Number.POSITIVE_INFINITY;
  }

  measure(next: PatternNode, min: number, max: number): void {
    this.shortest = next.shortest + min;
    this.longest = next.longest + max;
    this.flexible = next.flexible + (min === max ? 0 : 1);
    // Otherwise some lengths fall between one count of characters and the next.
    const isSteady =
      min === max || next.longest - next.shortest >= this.chars.width - 1;
    this.isDense = next.isDense && isSteady;
  }

  /**
   * Whether `left` more units lead to the end, `count` characters of a SPAN
   * being behind already.
   */
  can(left: number, count = 0): boolean {
    if (left < 0 || left > this.longest) return false;
    if (count === 0) {
      if (left < this.shortest) return false;
      if (this.isDense) return true;
    }
    switch (this.kind) {
      case SPLIT: {
        const at = left - this.shortest;
        let known = this.known[at];
        if (known === undefined) {
          known = this.options.some((option) => option.can(left));
          this.known[at] = known;
          this.pay();
        }
        return known;
      }
      case AHEAD:
        return (
          this.next.can(left) && (this.negate || this.options[0]!.can(left))
        );
      case SPAN: {
        const { min, max } = this;
        const { width } = this.chars;
        const most = left - Math.max(0, min - count) * width;
        if (min === max) return this.next.can(most);
        const least = left - (max - count) * width;
        return most >= 0 && this.sum(most) > this.sum(least - width);
      }
      default:
        return this.next.can(left);
    }
  }

  /** The options of a SPLIT that lead to the end. */
  optionsFor(left: number): readonly PatternNode[] {
    const at = left - this.shortest;
    let options = this.viable[at];
    if (options === undefined) {
      options = this.options.filter((option) => option.can(left));
      if (options.length === this.options.length) options = this.options;
      this.viable[at] = options;
    }
    return options;
  }

  private sum(left: number): number {
    const { next } = this;
    const { width } = this.chars;
    const { shortest, longest } = next;
    // Beyond what the rest can take, there is nothing more to count.
    const beyond = Math.max(0, Math.ceil((left - longest) / width));
    const at = left - beyond * width - shortest;
    for (let n = this.sums.length; n <= at; n++) {
      const before = n < width ? 0 : this.sums[n - width]!;
      this.sums[n] = before + (next.can(shortest + n) ? 1 : 0);
      this.pay();
    }
    return at < 0 ? 0 : this.sums[at]!;
  }

  private pay(): void {
    if (--this.budget.left < 0) throw new UnsupportedPattern("it is too large");
  }
}

/** Numbers that the nodes of a graph may still keep: some 8 bytes each. */
interface Budget {
  left: number;
}

const MAX_KEPT = 1_000_000;
const MAX_NODES = 200_000;
/** Nodes that calls can follow one after another without harm. */
const DEEP = 1000;
/** Repetitions of a group beyond this many optional ones are not counted. */
const MAX_COUNTED = 100;

/** `(?=.*a)`: when it holds anywhere, it does at the start of the line. */
const REACHES = /^\(\?=(?:\.|\\\w|\[[^\]]*\])\*/;

type Alternatives = readonly AST.Alternative[];

const isLookaround = (node: AST.Node): node is AST.LookaroundAssertion =>
  node.type === "Assertion" &&
  (node.kind === "lookahead" || node.kind === "lookbehind");

const isGroup = (node: AST.Node): node is AST.Group | AST.CapturingGroup =>
  node.type === "Group" || node.type === "CapturingGroup";

/** The fewest units a part of a pattern takes. */
export function shortestOf(part: AST.Element | Alternatives): number {
  if (Array.isArray(part)) {
    const lengths = (part as Alternatives).map(({ elements }) =>
      elements.reduce((sum, element) => sum + shortestOf(element), 0),
    );
    return lengths.reduce((a, b) => Math.min(a, b));
  }
  const element = part as AST.Element;
  switch (element.type) {
    case "Assertion":
    case "Backreference":
      return 0;
    case "Quantifier":
      return element.min === 0 ? 0 : element.min * shortestOf(element.element);
    case "Group":
    case "CapturingGroup":
      return shortestOf(element.alternatives);
    default:
      return 1;
  }
}

/** Whether every way through starts with `^`, or ends with `$`. */
export function isAnchored(all: Alternatives, side: "start" | "end"): boolean {
  return all.every(({ elements }) => {
    const element = elements.at(side === "start" ? 0 : -1);
    if (element === undefined) return false;
    return isGroup(element)
      ? isAnchored(element.alternatives, side)
      : element.type === "Assertion" && element.kind === side;
  });
}

/** Builds graphs from their end to their start. */
export class GraphBuilder {
  readonly end: PatternNode;
  /** The end of all that must not be found. */
  private readonly found: PatternNode;
  /** Anything up to the end. */
  readonly rest: PatternNode;
  private readonly nodes: PatternNode[] = [];
  private readonly budget: Budget = { left: MAX_KEPT };
  /** For how many units beyond their fewest all nodes are worked out. */
  private prepared = 0;
  /**
   * True while every walk to the end gives a match, so that running the regex
   * on it would be wasted.
   */
  exact = true;
  /** True while a walk only has lengths to mind: no way can turn out wrong. */
  isPlain = true;
  /** True while all characters are usual: a condition as wide is not followed. */
  usual = true;
  /** True once a pattern was found free to go on beyond what it describes. */
  unanchored = false;
  /** The text of the groups that backreferences repeat. */
  bindings: ReadonlyMap<AST.CapturingGroup, string> = new Map();

  constructor() {
    this.end = this.node(END);
    this.found = this.node(FOUND);
    this.rest = this.filler(this.end);
  }

  private node(kind: number, next?: PatternNode): PatternNode {
    const { nodes } = this;
    if (nodes.length === MAX_NODES) {
      throw new UnsupportedPattern("it is too large");
    }
    const node = new PatternNode(kind, nodes.length + 1, this.budget, next);
    nodes.push(node);
    return node;
  }

  /** The most units beyond the fewest that are worth working out. */
  get room(): number {
    return Math.floor(MAX_KEPT / 2 / this.nodes.length);
  }

  /**
   * Works out what can take up to `extra` units beyond the fewest, from the
   * end of the graph to its start: `can` would otherwise call itself once for
   * every node on the way.
   */
  prepare(start: PatternNode, extra: number): void {
    if (start.isDense || this.nodes.length < DEEP) return;
    for (; this.prepared <= extra; this.prepared++) {
      for (const node of this.nodes) node.can(node.shortest + this.prepared);
    }
  }

  span(chars: CharClass, min: number, max: number, next: PatternNode) {
    const node = this.node(SPAN, next);
    node.chars = chars;
    node.min = min;
    node.max = max;
    node.measure(next, min * chars.width, max * chars.width);
    this.usual &&= chars.isUsual;
    return node;
  }

  filler(next: PatternNode): PatternNode {
    return this.span(ANY, 0, Number.POSITIVE_INFINITY, next);
  }

  split(options: readonly PatternNode[]): PatternNode {
    if (options.length === 1) return options[0]!;
    const node = this.node(SPLIT);
    node.options = options;
    node.shortest = Number.POSITIVE_INFINITY;
    node.longest = Number.NEGATIVE_INFINITY;
    for (const option of [...options].sort((a, b) => a.shortest - b.shortest)) {
      const { shortest, longest, flexible, isDense } = option;
      const isNext = node.longest < 0 || shortest <= node.longest + 1;
      node.isDense &&= isDense && isNext;
      node.shortest = Math.min(node.shortest, shortest);
      node.longest = Math.max(node.longest, longest);
      node.flexible = Math.max(node.flexible, flexible);
    }
    return node;
  }

  ahead(body: PatternNode, negate: boolean, next: PatternNode): PatternNode {
    const node = this.node(AHEAD, next);
    node.options = [body];
    node.negate = negate;
    node.isDense &&= negate;
    return node;
  }

  private text(text: string, next: PatternNode): PatternNode {
    return [...text].reduceRight(
      (then, char) => this.span(literalOf(char), 1, 1, then),
      next,
    );
  }

  /** A whole pattern, with free text on its open sides when it `fills`. */
  pattern(all: Alternatives, flags: string, fills: boolean): PatternNode {
    return this.split(
      all.map((branch) => {
        const starts =
          flags.includes("y") ||
          isAnchored([branch], "start") ||
          branch.elements.every(({ raw }) => REACHES.test(raw));
        const ends = isAnchored([branch], "end");
        if (!starts || !ends) this.unanchored = true;
        const next = fills && !ends ? this.rest : this.end;
        const node = this.sequence(branch.elements, next, flags);
        return fills && !starts ? this.filler(node) : node;
      }),
    );
  }

  alternatives(
    all: Alternatives,
    next: PatternNode,
    flags: string,
    consumes = false,
  ): PatternNode {
    return this.split(
      all.map(({ elements }) => this.sequence(elements, next, flags, consumes)),
    );
  }

  /** With `consumes`, matches of the empty text are left out. */
  private sequence(
    elements: readonly AST.Element[],
    next: PatternNode,
    flags: string,
    consumes = false,
  ): PatternNode {
    if (!consumes || elements.some((element) => shortestOf(element) > 0)) {
      return elements.reduceRight(
        (then, element) => this.element(element, then, flags),
        next,
      );
    }
    // One element is the first to take a character, those before it are empty.
    const firsts = elements.filter(({ type }) => type !== "Assertion");
    return this.split(
      firsts.map((first) =>
        elements.reduceRight((then, element) => {
          const skipped =
            element.start < first.start && element.type !== "Assertion";
          if (!skipped) {
            return this.element(element, then, flags, element === first);
          }
          // Even empty, it may ask something of what is around it.
          if (/[$^]|\\b|\(\?[=!<]/i.test(element.raw)) this.exact = false;
          return then;
        }, next),
      ),
    );
  }

  private element(
    node: AST.Element,
    next: PatternNode,
    flags: string,
    consumes = false,
  ): PatternNode {
    switch (node.type) {
      case "Quantifier":
        return this.quantifier(node, next, flags, consumes);
      case "CapturingGroup": {
        const bound = this.bindings.get(node);
        if (bound !== undefined) return this.text(bound, next);
        return this.alternatives(node.alternatives, next, flags, consumes);
      }
      case "Group": {
        const { add, remove } = node.modifiers ?? {};
        const kept = [...flags].filter((flag) => !remove?.raw.includes(flag));
        const own = kept.join("") + (add?.raw ?? "");
        return this.alternatives(node.alternatives, next, own, consumes);
      }
      case "Backreference":
        this.exact = false;
        return this.text(this.repeated(node), next);
      case "Assertion":
        return this.assertion(node, next, flags);
      default:
        return this.split(
          this.classes(node, flags).map((c) => this.span(c, 1, 1, next)),
        );
    }
  }

  /** What a backreference stands for. */
  private repeated({ resolved }: AST.Backreference): string {
    const bound = [resolved].flat().map((group) => this.bindings.get(group));
    return bound.find((text) => text !== undefined) ?? "";
  }

  private quantifier(
    { element, min: least, max }: AST.Quantifier,
    next: PatternNode,
    flags: string,
    consumes: boolean,
  ): PatternNode {
    if (element.type === "Assertion") {
      return least === 0 ? next : this.element(element, next, flags);
    }
    if (max === 0) return consumes ? this.split([]) : next;
    // Copies that may be empty are left out rather than walked in circles.
    const isEmptiable =
      element.type === "Backreference"
        ? this.repeated(element) === ""
        : shortestOf(element) === 0;
    // Such a copy may still ask something of what is around it.
    if (isEmptiable && least > 0) this.exact = false;
    const min = Math.max(isEmptiable ? 0 : least, consumes ? 1 : 0);
    if (!isGroup(element) && element.type !== "Backreference") {
      const classes = this.classes(element, flags);
      if (classes.length === 1) return this.span(classes[0]!, min, max, next);
    }
    const copy = (then: PatternNode) =>
      this.element(element, then, flags, isEmptiable);
    if (max - min > MAX_COUNTED) {
      if (max < Number.POSITIVE_INFINITY) this.exact = false;
      const loop = this.node(SPLIT, next);
      loop.longest = Number.POSITIVE_INFINITY;
      loop.flexible++;
      loop.isDense = false;
      const again = copy(loop);
      loop.options = [again, next];
      return min === 0 ? loop : this.times(min - 1, copy, again);
    }
    let node = next;
    for (let i = min; i < max; i++) node = this.split([copy(node), next]);
    return this.times(min, copy, node);
  }

  private times(
    count: number,
    copy: (then: PatternNode) => PatternNode,
    next: PatternNode,
  ): PatternNode {
    let node = next;
    for (let i = 0; i < count; i++) node = copy(node);
    return node;
  }

  private assertion(
    node: AST.Assertion,
    next: PatternNode,
    flags: string,
  ): PatternNode {
    const { parent } = node;
    const isFirst =
      parent.type === "Alternative" &&
      parent.parent.type === "Pattern" &&
      parent.elements[0] === node;
    if (node.kind === "start" || node.kind === "end") {
      // With `m` it also holds next to a line break: left to the final check.
      if (flags.includes("m")) {
        this.exact = false;
        return next;
      }
      if (node.kind === "start") {
        this.isPlain &&= isFirst;
        return this.node(START, next);
      }
      // What may follow the end of the text is left to the final check too.
      if (next !== this.end && next !== this.rest) this.exact = false;
      return this.node(FINISH, next);
    }
    this.exact = false;
    this.isPlain = false;
    if (node.kind === "word") {
      const boundary = this.node(BOUNDARY, next);
      boundary.negate = node.negate;
      const [word] = classesOf("\\w", "", "");
      const [other] = classesOf("\\W", "", "");
      boundary.options = [
        this.span(word!, 1, 1, this.rest),
        this.split([
          this.span(other!, 1, 1, this.rest),
          this.node(FINISH, this.end),
        ]),
      ];
      return boundary;
    }
    if (node.kind === "lookbehind") {
      // What must come before the whole pattern is as good as a part of it.
      if (isFirst && !node.negate) {
        return this.alternatives(node.alternatives, next, flags);
      }
      const behind = this.node(BEHIND, next);
      behind.behind = new RegExp(`${node.raw}$`, flags.replace(/[gy]/g, ""));
      return behind;
    }
    if (!isLookaround(node)) throw new UnsupportedPattern("unknown syntax");
    const { negate, raw } = node;
    // What is banned is not known for sure: left to the final check.
    const isVague = flags.includes("m") || /\\(?:[1-9]|k<)/.test(raw);
    if (negate && isVague) return next;
    const until = negate ? this.found : this.rest;
    const body = this.alternatives(node.alternatives, until, flags);
    return this.ahead(body, negate, next);
  }

  private classes(node: AST.Element, flags: string): readonly CharClass[] {
    if (node.type === "Character") {
      const char = String.fromCodePoint(node.value);
      if (/^[\ud800-\udfff]$/.test(char)) this.exact = false;
      const lower = char.toLowerCase();
      const upper = char.toUpperCase();
      if (!flags.includes("i") || lower === upper) return [literalOf(char)];
      return classesOf(node.raw, flags, lower + upper);
    }
    const classes = classesOf(node.raw, flags, namedIn(node));
    if (/^[\ud800-\udfff]$/.test(classes[0]?.table[0] ?? "")) {
      this.exact = false;
    }
    return classes;
  }
}

/** Letters found in actual names, among the hundreds that Latin has. */
const COMMON =
  "ÀÁÂÃÄÅÆÇÈÉÊËÍÎÏÑÓÔÖØÙÚÛÜàáâãäåæçèéêëíîïñóôöøùúûüßœąćčęěğłńňőřśşšůűźżž";
/** Where the scripts that {@link COMMON} speaks for end. */
const LATIN_END = 0x24f;
/** Characters listed by the ranges of a class beyond ASCII, as samples. */
const RANGE_SAMPLES = 48;

/** The characters beyond ASCII that a class spells out, some of each range. */
function namedIn(node: AST.Element): string {
  if (node.type === "CharacterClass" && node.negate) return "";
  if (!/[^ -~]|\\[pux]/.test(node.raw)) return "";
  let named = COMMON;
  visitRegExpAST(node, {
    onCharacterEnter({ value }) {
      named += String.fromCodePoint(value);
    },
    onCharacterClassRangeEnter({ min, max }) {
      const from = Math.max(min.value, LATIN_END);
      const step = Math.max(1, (max.value - from) / RANGE_SAMPLES);
      for (let code = from; code < max.value; code += step) {
        named += String.fromCodePoint(Math.round(code));
      }
    },
  });
  return named;
}
