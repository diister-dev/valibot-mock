import {
  type AST,
  parseRegExpLiteral,
  visitRegExpAST,
} from "@eslint-community/regexpp";
import { ANY, type CharTable, EMPTY } from "./pattern-chars.ts";
import {
  clip,
  intersect,
  type Lengths,
  UnsupportedPattern,
} from "./pattern-lengths.ts";
import {
  AHEAD,
  BEHIND,
  BOUNDARY,
  isZeroWidth,
  NEXT_IN,
  NO_BOUNDARY,
  type NodeBuilder,
  PREVIOUS_IN,
  type PatternNode,
  REST_IN,
  SEQUENCE,
} from "./pattern-nodes.ts";

/** Nesting beyond this is refused: every pass over the tree is recursive. */
const MAX_DEPTH = 300;
/** Captured lengths tried for the groups of one scope, all combined. */
const MAX_BINDINGS = 48;

type Alternatives = AST.Alternative[];
interface Widths {
  min: number;
  max: number;
}

/** What is known of a regex whatever the bounds, computed once. */
export interface Analysis {
  readonly regex: RegExp;
  readonly alternatives: Alternatives;
  readonly widths: Map<AST.Node, Widths>;
  readonly groups: Map<AST.CapturingGroup, number>;
  /** Groups whose text a backreference repeats, by the alternative holding both. */
  readonly scopes: Map<AST.Alternative, AST.CapturingGroup[]>;
  /** The groups a backreference may stand for; none when it is always empty. */
  readonly bound: Map<AST.Backreference, AST.CapturingGroup[]>;
  /** Backreferences to a group captured by an earlier lookahead. */
  readonly inlined: Map<AST.Backreference, AST.CapturingGroup>;
  /** Shortest and longest match of the whole pattern. */
  readonly min: number;
  readonly max: number;
}

const product = (a: number, b: number): number =>
  a === 0 || b === 0 ? 0 : a * b;

const isLookaround = (node: AST.Node): node is AST.LookaroundAssertion =>
  node.type === "Assertion" &&
  (node.kind === "lookahead" || node.kind === "lookbehind");

const covers = (outer: AST.Node, inner: AST.Node): boolean =>
  outer.start <= inner.start && inner.end <= outer.end;

export function analyze(regex: RegExp): Analysis {
  const { alternatives } = parseRegExpLiteral(regex).pattern;
  const analysis: Analysis = {
    regex,
    alternatives,
    widths: new Map(),
    groups: new Map(),
    scopes: new Map(),
    bound: new Map(),
    inlined: new Map(),
    min: 0,
    max: 0,
  };
  const { min, max } = widthsOfAll(alternatives, analysis.widths, 0);
  const groups: AST.CapturingGroup[] = [];
  for (const alternative of alternatives) {
    visitRegExpAST(alternative, {
      onCapturingGroupEnter: (group) => {
        groups.push(group);
      },
    });
  }
  for (const group of groups) {
    analysis.groups.set(group, analysis.groups.size);
    if (group.references.length > 0) relate(group, analysis);
  }
  return { ...analysis, min, max };
}

function widthsOfAll(
  alternatives: Alternatives,
  known: Map<AST.Node, Widths>,
  depth: number,
): Widths {
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  for (const alternative of alternatives) {
    const own = { min: 0, max: 0 };
    for (const element of alternative.elements) {
      const widths = widthsOf(element, known, depth + 1);
      own.min += widths.min;
      own.max += widths.max;
    }
    known.set(alternative, own);
    min = Math.min(min, own.min);
    max = Math.max(max, own.max);
  }
  return { min, max };
}

function widthsOf(
  node: AST.Element,
  known: Map<AST.Node, Widths>,
  depth: number,
): Widths {
  if (depth > MAX_DEPTH)
    throw new UnsupportedPattern("it is nested too deeply");
  let widths: Widths;
  switch (node.type) {
    case "Assertion":
      if (isLookaround(node)) widthsOfAll(node.alternatives, known, depth);
      widths = { min: 0, max: 0 };
      break;
    case "Quantifier": {
      const inner = widthsOf(node.element, known, depth + 1);
      widths = {
        min: product(inner.min, node.min),
        max: product(inner.max, node.max),
      };
      break;
    }
    case "Group":
    case "CapturingGroup":
      widths = widthsOfAll(node.alternatives, known, depth);
      break;
    case "Backreference":
      widths = { min: 0, max: Number.POSITIVE_INFINITY };
      break;
    case "Character":
      widths = node.value > 0xffff ? { min: 2, max: 2 } : { min: 1, max: 1 };
      break;
    case "CharacterClass":
    case "ExpressionCharacterClass":
      // `v` classes may hold strings of any length, the empty one included.
      widths =
        node.type === "ExpressionCharacterClass" || node.unicodeSets
          ? { min: /\\q/.test(node.raw) ? 0 : 1, max: node.raw.length + 2 }
          : { min: 1, max: 2 };
      break;
    default:
      widths = { min: 1, max: 2 };
  }
  known.set(node, widths);
  return widths;
}

/**
 * Finds what each backreference to `group` can stand for. A group is only
 * readable from what follows it within the innermost alternative holding both:
 * from anywhere else it is either not captured yet or captured by a branch
 * that was not taken, and the reference matches the empty string.
 */
function relate(group: AST.CapturingGroup, analysis: Analysis): void {
  let scope: AST.Alternative | null = null;
  for (const reference of group.references) {
    let common = group as AST.Node | null;
    let child: AST.Node = group;
    let lookaround = null as AST.LookaroundAssertion | null;
    while (common && !(common !== group && covers(common, reference))) {
      if (isLookaround(common)) {
        lookaround = common;
      }
      child = common;
      common = common.parent;
    }
    if (
      common?.type !== "Alternative" ||
      covers(group, reference) ||
      child.start > reference.start ||
      lookaround?.negate
    ) {
      continue;
    }
    if (lookaround) {
      analysis.inlined.set(reference, group);
      continue;
    }
    const known = analysis.bound.get(reference);
    if (known) known.push(group);
    else analysis.bound.set(reference, [group]);
    if (!scope || covers(common, scope)) scope = common;
  }
  if (!scope) return;
  const known = analysis.scopes.get(scope);
  if (known) known.push(group);
  else analysis.scopes.set(scope, [group]);
}

/** Whether a node touches the start or the end of the string. */
type Edge = 0 | 1 | 2;
const NOT: Edge = 0;
const MAYBE: Edge = 1;
const SURELY: Edge = 2;

/** What happens on the side of a node where the pattern itself ends. */
type Side = 0 | 1 | 2;
/** Something else of the pattern is there. */
const CLOSED: Side = 0;
/** Free, and left empty. */
export const OPEN: Side = 1;
/** Free, and filled with arbitrary text unless the pattern is anchored. */
export const FILL: Side = 2;

interface Context {
  start: Edge;
  end: Edge;
  head: Side;
  tail: Side;
  flags: string;
}

const isEdge = (node: AST.Node, kind: "start" | "end"): boolean =>
  node.type === "Assertion" && node.kind === kind;

/** Compiles analysed patterns into nodes over one table of classes. */
export class Compiler {
  /**
   * True while every string drawn from the nodes provably matches, so that
   * running the regex on it would be wasted.
   */
  exact = true;
  /** True once a pattern was found free to go on beyond what it describes. */
  unanchored = false;
  /** True once some node repeats the text of a group. */
  references = false;
  private readonly chars: CharTable;
  private readonly nodes: NodeBuilder;
  private analysis!: Analysis;
  private groupOffset = 0;
  private nextOffset = 0;
  /** Length imposed on the groups of the scopes being compiled; -1: unset. */
  private readonly bindings = new Map<AST.CapturingGroup, number>();
  private bindingBudget = MAX_BINDINGS;

  constructor(chars: CharTable, nodes: NodeBuilder) {
    this.chars = chars;
    this.nodes = nodes;
  }

  /** `sides` tells what surrounds a pattern that is not anchored. */
  compile(analysis: Analysis, sides: Side): PatternNode {
    this.analysis = analysis;
    this.groupOffset = this.nextOffset;
    this.nextOffset += analysis.groups.size;
    const { flags } = analysis.regex;
    return this.alternatives(analysis.alternatives, {
      start: SURELY,
      end: SURELY,
      // A sticky regex only matches from the first character.
      head: flags.includes("y") ? OPEN : sides,
      tail: sides,
      flags,
    });
  }

  private alternatives(all: Alternatives, context: Context): PatternNode {
    let branches = all;
    if (all.length > 1) {
      // A group that must be captured leaves no choice of branch.
      for (const [group, length] of this.bindings) {
        if (length >= 0 && all.some((branch) => covers(branch, group))) {
          branches = branches.filter((branch) => covers(branch, group));
        }
      }
    }
    return this.nodes.choice(
      branches.map((branch) => this.alternative(branch, context)),
    );
  }

  private alternative(branch: AST.Alternative, context: Context): PatternNode {
    const groups = this.analysis.scopes.get(branch);
    if (!groups) return this.plainAlternative(branch, context);
    this.references = true;
    this.exact = false;
    // One variant per captured length: within a variant the group and its
    // references have the same, known, length, so lengths stay additive.
    const budget = this.bindingBudget;
    const perGroup = Math.max(2, Math.floor(budget ** (1 / groups.length)));
    const options = groups.map((group) =>
      this.bindingOptions(branch, group, perGroup, context.flags),
    );
    let combinations: number[][] = [[]];
    for (const lengths of options) {
      combinations = combinations.flatMap((before) =>
        lengths.map((length) => [...before, length]),
      );
      if (combinations.length > 2 * MAX_BINDINGS) {
        combinations.length = 2 * MAX_BINDINGS;
      }
    }
    this.bindingBudget = Math.max(
      2,
      Math.floor(budget / Math.max(1, combinations.length)),
    );
    const variants = combinations.map((lengths) => {
      groups.forEach((group, i) => {
        this.bindings.set(group, lengths[i]!);
      });
      return this.plainAlternative(branch, context);
    });
    for (const group of groups) this.bindings.delete(group);
    this.bindingBudget = budget;
    return this.nodes.choice(variants);
  }

  /** Lengths worth trying for a captured group; -1 when it may be skipped. */
  private bindingOptions(
    scope: AST.Alternative,
    group: AST.CapturingGroup,
    count: number,
    flags: string,
  ): number[] {
    const { lengths } = this.alternatives(group.alternatives, {
      start: MAYBE,
      end: MAYBE,
      head: CLOSED,
      tail: CLOSED,
      flags,
    });
    const options = new Set<number>();
    let optional = false;
    for (
      let node: AST.Node | null = group.parent;
      node && node !== scope;
      node = node.parent
    ) {
      if (node.type === "Quantifier" && node.min === 0) optional = true;
      if (
        (node.type === "Group" || node.type === "CapturingGroup") &&
        node.alternatives.length > 1
      ) {
        optional = true;
      }
    }
    if (optional) options.add(-1);
    const { limit } = this.nodes;
    const add = (length: number) => {
      const near = clip(lengths, length, limit)[0];
      if (near !== undefined) options.add(near);
    };
    // The short ones, then a spread, then what lets the group and one, two or
    // three references make up nearly all of a long string.
    for (let i = 0, n = lengths[0] ?? 0; i < count / 2; i++, n++) add(n);
    for (let i = 1; i <= count / 4; i++) {
      add(Math.floor((i * limit) / Math.floor(count / 4 + 1)));
    }
    const { min } = this.analysis.widths.get(scope)!;
    const others = min - this.analysis.widths.get(group)!.min;
    for (const copies of [2, 3, 4]) {
      const length = Math.floor((limit - others) / copies);
      if (length > 0) {
        add(length);
        add(length - 1);
      }
    }
    return [...options];
  }

  private plainAlternative(
    branch: AST.Alternative,
    context: Context,
  ): PatternNode {
    const { elements } = branch;
    const { nodes } = this;
    const count = elements.length;
    if (count === 0) {
      if (context.head !== CLOSED || context.tail !== CLOSED) {
        this.unanchored = true;
      }
      return context.head === FILL || context.tail === FILL
        ? this.filler()
        : nodes.run([]);
    }

    const head = this.outer(elements, context.head, "start");
    const tail = this.outer(elements, context.tail, "end");
    const starts = this.edges(elements, context.start, head.filled, false);
    const ends = this.edges(elements, context.end, tail.filled, true);
    const parts: PatternNode[] = [];
    if (head.filled) parts.push(this.filler());
    if (head.line && context.flags.includes("m")) parts.push(this.line(true));
    for (let i = 0; i < count; i++) {
      parts.push(
        this.element(elements[i]!, {
          start: starts[i]!,
          end: ends[i]!,
          head: i === head.delegate ? context.head : CLOSED,
          tail: i === tail.delegate ? context.tail : CLOSED,
          flags: context.flags,
        }),
      );
    }
    if (tail.line && context.flags.includes("m")) parts.push(this.line(false));
    if (tail.filled) parts.push(this.filler());

    const node = nodes.sequence(parts);
    if (context.start === SURELY && context.end === SURELY) {
      node.lengths = this.withLookarounds(node, node.lengths);
    }
    return node;
  }

  /**
   * Decides who deals with the free side of a pattern: an anchor closes it, a
   * group holding an anchor or a lookaround decides per branch, and a
   * lookaround becomes ordinary text, which is the same thing there.
   */
  private outer(
    elements: readonly AST.Element[],
    side: Side,
    kind: "start" | "end",
  ): { filled: boolean; delegate: number; line: boolean } {
    if (side === CLOSED) return { filled: false, delegate: -1, line: false };
    const step = kind === "start" ? 1 : -1;
    const first = kind === "start" ? 0 : elements.length - 1;
    for (let i = first; elements[i]; i += step) {
      const element = elements[i]!;
      if (isEdge(element, kind)) {
        if (this.analysis.regex.multiline) this.unanchored = true;
        return { filled: false, delegate: -1, line: side === FILL };
      }
      if (i === first && this.decidesSide(element, kind)) {
        return { filled: false, delegate: i, line: false };
      }
      if (element.type !== "Assertion") break;
    }
    this.unanchored = true;
    return { filled: side === FILL, delegate: -1, line: false };
  }

  private decidesSide(element: AST.Element, kind: "start" | "end"): boolean {
    if (element.type === "Assertion") {
      return (
        element.kind === (kind === "start" ? "lookbehind" : "lookahead") &&
        !element.negate &&
        !this.feedsReference(element)
      );
    }
    if (element.type === "CapturingGroup" && element.references.length > 0) {
      return false;
    }
    return (
      (element.type === "Group" || element.type === "CapturingGroup") &&
      (kind === "start" ? /\^|\(\?<=/ : /\$|\(\?=/).test(element.raw)
    );
  }

  /** For each element, whether the string starts (ends) right there. */
  private edges(
    elements: readonly AST.Element[],
    outside: Edge,
    filled: boolean,
    backwards: boolean,
  ): Edge[] {
    const edges: Edge[] = new Array(elements.length);
    let edge: Edge = filled ? MAYBE : outside;
    if (outside === NOT) edge = NOT;
    for (let n = 0; n < elements.length; n++) {
      const i = backwards ? elements.length - 1 - n : n;
      edges[i] = edge;
      const { min, max } = this.analysis.widths.get(elements[i]!)!;
      if (min > 0) edge = NOT;
      else if (max > 0 && edge === SURELY) edge = MAYBE;
    }
    return edges;
  }

  /** Text about which nothing is asked. */
  filler(): PatternNode {
    return this.nodes.span(ANY, 0, Number.POSITIVE_INFINITY);
  }

  /** With `m`, an anchor also holds next to a line break. */
  private line(before: boolean): PatternNode {
    const { nodes } = this;
    const lineBreak = nodes.char(this.chars.literal("\n", ""), 1);
    const more = before
      ? [this.filler(), lineBreak]
      : [lineBreak, this.filler()];
    return nodes.choice([nodes.run([]), nodes.sequence(more)]);
  }

  /**
   * Lookaheads at the very start, and lookbehinds at the very end, see the
   * whole string: their lengths are the string's.
   */
  private withLookarounds(node: PatternNode, lengths: Lengths): Lengths {
    const kids = node.kind === SEQUENCE ? node.kids : [node];
    let kept = lengths;
    for (let i = 0; i < kids.length && isZeroWidth(kids[i]!); i++) {
      const kid = kids[i]!;
      if (kid.kind === AHEAD) kept = intersect(kept, kid.kids[0]!.lengths);
    }
    for (let i = kids.length - 1; i >= 0 && isZeroWidth(kids[i]!); i--) {
      const kid = kids[i]!;
      if (kid.kind === BEHIND) kept = intersect(kept, kid.kids[0]!.lengths);
    }
    return kept;
  }

  private element(node: AST.Element, context: Context): PatternNode {
    const { nodes } = this;
    switch (node.type) {
      case "Character":
        return this.character(node.value, context.flags);
      case "CharacterSet":
      case "CharacterClass":
      case "ExpressionCharacterClass":
        return this.set(node, context.flags);
      case "Group": {
        const { modifiers } = node;
        let { flags } = context;
        if (modifiers) {
          flags += modifiers.add.raw;
          for (const flag of modifiers.remove?.raw ?? "") {
            flags = flags.replaceAll(flag, "");
          }
        }
        return this.alternatives(node.alternatives, { ...context, flags });
      }
      case "CapturingGroup": {
        const imposed = this.bindings.get(node);
        if (imposed === -1) return nodes.never();
        const body = this.alternatives(node.alternatives, context);
        if (!this.references || node.references.length === 0) return body;
        return nodes.capture(this.groupId(node), body, imposed);
      }
      case "Quantifier":
        return this.quantifier(node, context);
      case "Backreference": {
        const group = this.analysis.bound
          .get(node)
          ?.find((candidate) => (this.bindings.get(candidate) ?? -1) >= 0);
        if (group) {
          return nodes.reference(
            this.groupId(group),
            this.bindings.get(group)!,
          );
        }
        this.exact = false;
        const inlined = this.analysis.inlined.get(node);
        return inlined
          ? this.alternatives(inlined.alternatives, context)
          : nodes.run([]);
      }
      case "Assertion":
        return this.assertion(node, context);
      default:
        throw new UnsupportedPattern("it uses unknown syntax");
    }
  }

  private groupId(group: AST.CapturingGroup): number {
    return this.groupOffset + this.analysis.groups.get(group)!;
  }

  private quantifier(node: AST.Quantifier, context: Context): PatternNode {
    const { nodes } = this;
    const { min, max } = node;
    const inner: Context = {
      ...context,
      start: max > 1 && context.start === SURELY ? MAYBE : context.start,
      end: max > 1 && context.end === SURELY ? MAYBE : context.end,
      head: CLOSED,
      tail: CLOSED,
    };
    const imposed = [...this.bindings].filter(
      ([group, length]) => length >= 0 && covers(node, group),
    );
    if (imposed.length === 0) {
      return nodes.repeat(this.element(node.element, inner), min, max);
    }
    // Only the last iteration's capture is readable afterwards.
    if (max === 0) return nodes.never();
    const last = this.element(node.element, inner);
    for (const [group] of imposed) this.bindings.delete(group);
    const others = this.element(node.element, inner);
    for (const [group, length] of imposed) this.bindings.set(group, length);
    return nodes.sequence([
      nodes.repeat(others, Math.max(0, min - 1), max - 1),
      last,
    ]);
  }

  private assertion(node: AST.Assertion, context: Context): PatternNode {
    const { nodes } = this;
    if (node.kind === "word") {
      this.exact = false;
      this.chars.useBoundaries();
      return nodes.zeroWidth(node.negate ? NO_BOUNDARY : BOUNDARY, 0);
    }
    if (!isLookaround(node)) {
      const edge = node.kind === "start" ? context.start : context.end;
      if (edge === SURELY) return nodes.run([]);
      this.exact = false;
      if (context.flags.includes("m")) {
        const lineBreak = this.chars.literal("\n", "");
        return nodes.zeroWidth(
          node.kind === "start" ? PREVIOUS_IN : NEXT_IN,
          lineBreak,
        );
      }
      return edge === NOT ? nodes.never() : nodes.run([]);
    }
    this.exact = false;
    const ahead = node.kind === "lookahead";
    if (node.negate) return this.negated(node, ahead, context.flags);
    if (this.feedsReference(node)) return nodes.run([]);
    if (ahead ? context.tail !== CLOSED : context.head !== CLOSED) {
      return this.alternatives(node.alternatives, context);
    }
    const body = this.alternatives(node.alternatives, {
      start: ahead ? context.start : SURELY,
      end: ahead ? SURELY : context.end,
      head: ahead ? CLOSED : FILL,
      tail: ahead ? FILL : CLOSED,
      flags: context.flags,
    });
    if (body.lengths.length === 0) return body;
    return nodes.zeroWidth(ahead ? AHEAD : BEHIND, 0, body);
  }

  /**
   * `(?=(x))\1` is how an atomic group is written: the reference draws `x`
   * itself, and imposing the lookahead too would ask for the same text twice.
   */
  private feedsReference(node: AST.LookaroundAssertion): boolean {
    for (const group of this.analysis.inlined.values()) {
      if (covers(node, group)) return true;
    }
    return false;
  }

  /**
   * Negative lookarounds about a single character become classes; the others
   * exclude few strings, and are left to the final check.
   */
  private negated(
    node: AST.LookaroundAssertion,
    ahead: boolean,
    flags: string,
  ): PatternNode {
    const { nodes, chars } = this;
    const { alternatives } = node;
    const single = (element: AST.Element | undefined): boolean =>
      element?.type === "Character" ||
      element?.type === "CharacterSet" ||
      (element?.type === "CharacterClass" && !element.unicodeSets);
    if (
      alternatives.every(
        (a) => a.elements.length === 1 && single(a.elements[0]),
      )
    ) {
      const id = chars.not(alternatives.map((a) => a.raw).join("|"), flags);
      return id === EMPTY
        ? nodes.run([])
        : nodes.zeroWidth(ahead ? NEXT_IN : PREVIOUS_IN, id);
    }
    const [gap, banned, ...more] = alternatives[0]!.elements;
    if (
      ahead &&
      alternatives.length === 1 &&
      more.length === 0 &&
      gap?.type === "Quantifier" &&
      gap.min === 0 &&
      gap.max === Number.POSITIVE_INFINITY &&
      gap.element.type !== "Group" &&
      gap.element.type !== "CapturingGroup" &&
      single(banned)
    ) {
      const id = chars.not(banned!.raw, flags);
      if (id !== EMPTY) return nodes.zeroWidth(REST_IN, id);
    }
    return nodes.run([]);
  }

  private character(value: number, flags: string): PatternNode {
    const char = String.fromCodePoint(value);
    if (value >= 0xd800 && value <= 0xdfff) this.exact = false;
    const id = this.chars.literal(char, flags);
    return id === EMPTY ? this.nodes.never() : this.nodes.char(id, char.length);
  }

  private set(
    node: AST.CharacterSet | AST.CharacterClass | AST.ExpressionCharacterClass,
    flags: string,
  ): PatternNode {
    const { chars, nodes } = this;
    const named = namedCharacters(node);
    const options: PatternNode[] = [];
    const id = chars.atom(node.raw, flags, named.text, named.complete);
    if (id !== EMPTY) {
      const { width, members } = chars.classes[id]!;
      const code = members[0]!.charCodeAt(0);
      if (width === 1 && code >= 0xd800 && code <= 0xdfff) this.exact = false;
      options.push(nodes.char(id, width));
      if (width === 1 && named.astral) {
        const wide = chars.astral(node.raw, flags, named.text);
        if (wide !== EMPTY) options.push(nodes.char(wide, 2));
      }
    }
    for (const text of named.strings) {
      options.push(
        nodes.sequence(
          [...text].map((c) => this.character(c.codePointAt(0)!, flags)),
        ),
      );
    }
    if (named.strings.length > 0) this.exact = false;
    return nodes.choice(options);
  }
}

/** Characters listed by the ranges of a class beyond ASCII, as samples. */
const RANGE_SAMPLES = 48;

interface Named {
  /** Non-ASCII characters the class names, sampled within ranges. */
  text: string;
  astral: boolean;
  /** Everything it accepts is printable ASCII. */
  complete: boolean;
  /** Members of `\q{…}` that are not single characters. */
  strings: string[];
}

const LATIN: ReadonlyArray<[number, number]> = [
  [0xc0, 0xd6],
  [0xd8, 0xf6],
  [0xf8, 0x17f],
];

/** What a class spells out, as opposed to what it merely tolerates. */
function namedCharacters(
  node: AST.CharacterSet | AST.CharacterClass | AST.ExpressionCharacterClass,
): Named {
  const named: Named = { text: "", astral: false, complete: true, strings: [] };
  const codes: number[] = [];
  const addRange = (lo: number, hi: number, samples: number) => {
    if (lo < 0x20 || hi > 0x7e) named.complete = false;
    const from = Math.max(lo, 0x80);
    const count = Math.min(samples, hi - from + 1);
    for (let i = 0; i < count; i++) {
      const code =
        from + Math.round((i * (hi - from)) / Math.max(1, count - 1));
      if (code < 0xd800 || code > 0xdfff) codes.push(code);
    }
  };
  const visit = (part: AST.Node): void => {
    switch (part.type) {
      case "Character":
        addRange(part.value, part.value, 1);
        break;
      case "CharacterClassRange":
        addRange(part.min.value, part.max.value, RANGE_SAMPLES);
        break;
      case "CharacterSet":
        if (part.kind === "property" && !part.negate) {
          for (const [lo, hi] of LATIN) addRange(lo, hi, 16);
        }
        if ((part.kind !== "digit" && part.kind !== "word") || part.negate) {
          named.complete = false;
        }
        break;
      case "CharacterClass":
        if (part.negate) named.complete = false;
        else part.elements.forEach(visit);
        break;
      case "ExpressionCharacterClass":
        named.complete = false;
        if (!part.negate) visit(part.expression);
        break;
      case "ClassIntersection":
      case "ClassSubtraction":
        named.complete = false;
        visit(part.left);
        break;
      case "ClassStringDisjunction":
        named.complete = false;
        for (const { elements } of part.alternatives) {
          const text = elements.map((c) => String.fromCodePoint(c.value));
          if (text.length === 1) visit(elements[0]!);
          else named.strings.push(text.join(""));
        }
        break;
      default:
        named.complete = false;
    }
  };
  visit(node);
  named.text = [...new Set(codes)]
    .map((code) => String.fromCodePoint(code))
    .join("");
  named.astral = codes.some((code) => code > 0xffff);
  return named;
}
