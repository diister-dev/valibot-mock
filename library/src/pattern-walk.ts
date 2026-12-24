/**
 * Walks along the graph of a pattern, drawing characters on the way. Whatever
 * else the text must satisfy (lookarounds, further patterns, a suffix) is
 * followed at the same time: each character is chosen among those that leave
 * all of it possible, and a way that ends nowhere is walked back.
 */
import type { CharClass } from "./pattern-chars.ts";
import {
  BEHIND,
  BOUNDARY,
  END,
  FINISH,
  type PatternNode,
  SPAN,
  SPLIT,
  START,
} from "./pattern-graph.ts";
import { type Cell, isIdle, State } from "./pattern-state.ts";
import { intBetween, pickOne, type Random } from "./random.ts";

/** Steps a walk may take, besides one a character, before it is given up. */
const WORK = 20_000;
/** Steps that running a regex on the text so far, which may backtrack, costs. */
const LOOK_BEHIND = 100;
/** States kept from one walk to the next. */
const MAX_STATES = 5000;

/** Where a walk stands after some characters of a SPAN. */
interface Step {
  readonly left: number;
  readonly state: State;
  readonly text: string;
  readonly tried: Cell[];
}

/** Draws texts that lead from the start of a graph to its end. */
export class Walker {
  /** Steps taken by all walks so far, for callers on a budget. */
  spent = 0;
  /** Whether the last walk tried everything: another would fail as well. */
  isThorough = true;
  private readonly start: PatternNode;
  private readonly isPlain: boolean;
  /** Where nothing but the graph itself has a say. */
  private free = new State();
  private random: Random = () => 0;
  private work = 0;
  /** Points of the current walk from which there is no way to the end. */
  private readonly dead = new Set<string>();

  /** With `isPlain`, only what is pending can make a way turn out wrong. */
  constructor(start: PatternNode, isPlain = false) {
    this.start = start;
    this.isPlain = isPlain;
  }

  /** A text of `size` units, or null when no way was found. */
  draw(size: number, random: Random): string | null {
    if (this.free.known > MAX_STATES) this.free = new State();
    this.random = random;
    const work = WORK + size;
    this.work = work;
    this.isThorough = true;
    this.dead.clear();
    const text = this.walk(this.start, size, this.free, "");
    this.spent += work - this.work;
    if (this.work < 0) this.isThorough = false;
    return text;
  }

  /** Walks from a node to the end, `text` being drawn already. */
  private walk(
    from: PatternNode,
    units: number,
    given: State,
    drawn: string,
  ): string | null {
    let node = from;
    let left = units;
    let state = given;
    let text = drawn;
    for (;;) {
      const isSure = this.isPlain && state.isFree;
      if (!isSure && --this.work < 0) return null;
      switch (node.kind) {
        case END:
          return left === 0 ? text : null;
        case SPAN:
          if (node.min !== node.max || !state.isFree) {
            const stop = this.stopOf(node, left);
            if (!isSure) {
              return this.spell(node, stop, left, state, text);
            }
            text += this.fill(node.chars, (left - stop) / node.chars.width);
            left = stop;
            break;
          }
          text += this.fill(node.chars, node.min);
          left -= node.min * node.chars.width;
          break;
        case SPLIT: {
          const options = node.optionsFor(left);
          if (options.length === 1) node = options[0]!;
          else if (isSure) node = pickOne(this.random, options);
          else return this.choose(node, options, left, state, text);
          continue;
        }
        case START:
          if (text !== "") return null;
          break;
        case FINISH:
          if (left > 0) return null;
          break;
        case BEHIND:
          this.work -= LOOK_BEHIND;
          if (!node.behind!.test(text)) {
            this.isThorough = false;
            return null;
          }
          break;
        default: {
          // An AHEAD, as is a BOUNDARY once the character before is known.
          let body = node.options[0]!;
          let isWanted = !node.negate;
          if (node.kind === BOUNDARY) {
            if (/\w$/.test(text) !== node.negate) body = node.options[1]!;
            isWanted = true;
          }
          // Its length was seen to when choosing the way here.
          if (isWanted && isIdle(body)) break;
          const joined = state.join(body, isWanted, text === "");
          if (!joined?.can(left)) {
            // Another character before a boundary may do.
            if (node.kind === BOUNDARY) this.isThorough = false;
            return null;
          }
          state = joined;
        }
      }
      node = node.next;
    }
  }

  /** Tries the options of a SPLIT, any of them first. */
  private choose(
    node: PatternNode,
    options: readonly PatternNode[],
    left: number,
    state: State,
    text: string,
  ): string | null {
    const { length } = options;
    if (this.isDead(node, 0, left, state)) return null;
    const first = Math.floor(this.random() * length);
    for (let i = 0; i < length; i++) {
      const option = options[(first + i) % length]!;
      const whole = this.walk(option, left, state, text);
      if (whole !== null) return whole;
    }
    this.dead.add(pointOf(node, 0, left, state));
    return null;
  }

  /** How many units to leave to what follows a SPAN: a fair share of them. */
  private stopOf(node: PatternNode, left: number): number {
    const { next, min, max } = node;
    const { width } = node.chars;
    if (next.longest === 0) return 0;
    const most = left - min * width;
    if (min === max) return most;
    const slack = most - next.shortest;
    // A uniform draw would let the first of many swallow half of the slack.
    const fair = Math.ceil((2 * slack) / (width * node.flexible));
    const more = intBetween(this.random, 0, Math.min(max - min, fair));
    const stop = most - more * width;
    return next.can(stop) ? stop : pickOne(this.random, stopsOf(node, 0, left));
  }

  /**
   * Draws the characters of a SPAN, then the rest. Better `stop` with that
   * many units left, but any other number may do.
   */
  private spell(
    node: PatternNode,
    stop: number,
    units: number,
    given: State,
    drawn: string,
  ): string | null {
    const { chars, next, min, max } = node;
    // A list rather than calls: texts can be longer than calls nest.
    const steps: Step[] = [
      { left: units, state: given, text: drawn, tried: [] },
    ];
    while (steps.length > 0) {
      const count = steps.length - 1;
      const { left, state, text, tried } = steps[count]!;
      const canStop = count >= min && next.can(left);
      let whole: string | null = null;
      if (tried.length === 0) {
        if (--this.work < 0) return null;
        if (this.isDead(node, count, left, state)) {
          steps.pop();
          continue;
        }
        if (state.isFree) {
          whole = this.complete(node, count, stop, left, state, text);
        } else if (canStop && left <= stop) {
          whole = this.walk(next, left, state, text);
        }
        if (whole !== null) return whole;
      }
      const onward = left - chars.width;
      const isOpen =
        !state.isFree && count < max && node.can(onward, count + 1);
      const cell = isOpen
        ? this.pickCell(state.cellsOf(chars), onward, tried)
        : null;
      if (cell !== null) {
        tried.push(cell);
        const longer = text + pickOne(this.random, cell.chars);
        steps.push({
          left: onward,
          state: cell.state,
          text: longer,
          tried: [],
        });
        continue;
      }
      if (!state.isFree && canStop && left > stop) {
        whole = this.walk(next, left, state, text);
        if (whole !== null) return whole;
      }
      this.dead.add(pointOf(node, count, left, state));
      steps.pop();
    }
    return null;
  }

  /** The end of a SPAN and the rest, once any character of its class does. */
  private complete(
    node: PatternNode,
    count: number,
    stop: number,
    left: number,
    state: State,
    text: string,
  ): string | null {
    const { chars, next } = node;
    const go = (to: number) => {
      const more = this.fill(chars, (left - to) / chars.width);
      return this.walk(next, to, state, text + more);
    };
    // What was pending may have led past `stop`.
    let whole = stop <= left ? go(stop) : null;
    for (const other of whole === null ? stopsOf(node, count, left) : []) {
      whole ??= go(other);
    }
    return whole;
  }

  /** One of the cells not `tried` from which `left` units may do. */
  private pickCell(
    cells: readonly Cell[],
    left: number,
    tried: readonly Cell[],
  ): Cell | null {
    let picked: Cell | null = null;
    let total = 0;
    for (const cell of cells) {
      if (!cell.state.can(left) || tried.includes(cell)) continue;
      total += cell.weight;
      if (picked === null || this.random() * total < cell.weight) picked = cell;
    }
    return picked;
  }

  private fill({ table }: CharClass, count: number): string {
    const { random } = this;
    const { length } = table;
    if (length === 1) return table[0]!.repeat(count);
    let text = "";
    for (let i = 0; i < count; i++) {
      text += table[Math.floor(random() * length)]!;
    }
    return text;
  }

  private isDead(
    node: PatternNode,
    count: number,
    left: number,
    state: State,
  ): boolean {
    const { dead } = this;
    return dead.size > 0 && dead.has(pointOf(node, count, left, state));
  }
}

const pointOf = (
  node: PatternNode,
  count: number,
  left: number,
  state: State,
): string => `${node.index}.${count}.${left}.${state.id}`;

/** The numbers of units with which the rest can follow a SPAN. */
function stopsOf(node: PatternNode, count: number, left: number): number[] {
  const { width } = node.chars;
  const stops: number[] = [];
  const least = Math.max(0, left - (node.max - count) * width);
  let stop = left - Math.max(0, node.min - count) * width;
  for (; stop >= least; stop -= width) {
    if (node.next.can(stop)) stops.push(stop);
  }
  return stops;
}
