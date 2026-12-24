/**
 * What a text must still satisfy besides the pattern being walked along:
 * lookarounds, further patterns, a suffix. As for a regex engine without
 * backtracking, the state after some characters is where each condition stands
 * in its own graph, and characters lead from one state to the next.
 */
import type { CharClass } from "./pattern-chars.ts";
import {
  END,
  FINISH,
  FOUND,
  type PatternNode,
  SPAN,
  SPLIT,
  START,
} from "./pattern-graph.ts";

/** Chance of characters that a class alone would not have given. */
const RARE = 1 / 20;

/** `count` characters into a SPAN, or at a node that takes none. */
interface Position {
  readonly node: PatternNode;
  readonly count: number;
}

type Positions = Map<string, Position>;

/** Some position must reach an END or, unless `wanted`, none a FOUND. */
interface Condition {
  readonly wanted: boolean;
  readonly positions: Positions;
}

/** Characters of a class that all lead to the same state. */
export interface Cell {
  readonly state: State;
  readonly chars: readonly string[];
  readonly weight: number;
}

/** Adds the positions reached from `node` without taking any character. */
function reach(
  node: PatternNode,
  count: number,
  isStart: boolean,
  positions: Positions,
): void {
  switch (node.kind) {
    case SPAN: {
      const key = `${node.index}.${count}`;
      if (positions.has(key)) return;
      if (count < node.max) positions.set(key, { node, count });
      if (count >= node.min) reach(node.next, 0, isStart, positions);
      return;
    }
    case SPLIT:
      for (const option of node.options) reach(option, 0, isStart, positions);
      return;
    case START:
      if (isStart) reach(node.next, 0, isStart, positions);
      return;
    case END:
    case FOUND:
    case FINISH:
      positions.set(`${node.index}`, { node, count: 0 });
      return;
    default:
      // Conditions on conditions are left to the final check.
      reach(node.next, 0, isStart, positions);
  }
}

/** Whether nothing but the number of characters matters from `node` on. */
export function isIdle(node: PatternNode): boolean {
  if (node.kind === END) return true;
  const isWide = node.kind === SPAN && node.chars.isWide;
  return (isWide || node.kind === FINISH) && isIdle(node.next);
}

/** Whether a condition is met whatever follows. */
const isMet = ({ wanted, positions }: Condition): boolean =>
  wanted
    ? [...positions.values()].some(
        ({ node }) =>
          node.shortest === 0 && node.longest === Infinity && isIdle(node),
      )
    : positions.size === 0;

/** Whether a condition cannot be met any more. */
const isFailed = ({ wanted, positions }: Condition): boolean =>
  wanted
    ? positions.size === 0
    : [...positions.values()].some(({ node }) => node.kind === FOUND);

export class State {
  readonly id: number;
  /** Nothing is asked for any more. */
  readonly isFree: boolean;
  private readonly conditions: readonly Condition[];
  /** All the states of a graph, by their conditions. */
  private readonly states: Map<string, State>;
  /** Where characters lead, by the positions that accept them. */
  private readonly steps = new Map<string, State | null>();
  /** Where conditions lead, by their index: negative at the start of a text. */
  private readonly joins = new Map<number, State | null>();
  private readonly cells = new Map<CharClass, Cell[]>();
  private readonly alive: (boolean | undefined)[] = [];

  constructor(
    states: Map<string, State> = new Map(),
    conditions: readonly Condition[] = [],
  ) {
    this.id = states.size;
    this.states = states;
    this.conditions = conditions;
    this.isFree = conditions.length === 0;
    if (this.isFree) states.set("", this);
  }

  /** Whether each condition may be met by `left` more units. */
  can(left: number): boolean {
    this.alive[left] ??= this.conditions.every(({ wanted, positions }) => {
      const all = [...positions.values()];
      if (left === 0) {
        // The positions that need no more characters are all known.
        return (
          wanted === all.some(({ node }) => node.kind !== SPAN && node.can(0))
        );
      }
      return !wanted || all.some(({ node, count }) => node.can(left, count));
    });
    return this.alive[left]!;
  }

  /** How many states are remembered. */
  get known(): number {
    return this.states.size;
  }

  /** The state with one more condition, or null when it cannot be met. */
  join(body: PatternNode, wanted: boolean, isStart: boolean): State | null {
    const key = isStart ? -body.index : body.index;
    let joined = this.joins.get(key);
    if (joined === undefined) {
      const positions: Positions = new Map();
      reach(body, 0, isStart, positions);
      joined = this.with([...this.conditions, { wanted, positions }]);
      this.joins.set(key, joined);
    }
    return joined;
  }

  /** The state of these conditions, or null when one cannot be met. */
  private with(conditions: readonly Condition[]): State | null {
    if (conditions.some(isFailed)) return null;
    const pending = new Map<string, Condition>();
    for (const condition of conditions) {
      const { wanted, positions } = condition;
      if (isMet(condition)) continue;
      pending.set(`${wanted}:${[...positions.keys()].sort()}`, condition);
    }
    const key = [...pending.keys()].sort().join(";");
    let state = this.states.get(key);
    if (state === undefined) {
      state = new State(this.states, [...pending.values()]);
      this.states.set(key, state);
    }
    return state;
  }

  /** The state after one more character, or null when it breaks a condition. */
  private after(char: string): State | null {
    let key = "";
    for (const { positions } of this.conditions) {
      for (const { node } of positions.values()) {
        key += node.kind === SPAN && node.chars.accepts(char) ? "1" : "0";
      }
    }
    let next = this.steps.get(key);
    if (next === undefined) {
      next = this.with(
        this.conditions.map(({ wanted, positions }) => {
          const reached: Positions = new Map();
          for (const { node, count } of positions.values()) {
            if (node.kind !== SPAN || !node.chars.accepts(char)) continue;
            // Without a maximum, all counts from the minimum on are the same.
            const isCounted = node.max < Infinity || count < node.min;
            reach(node, isCounted ? count + 1 : count, false, reached);
          }
          return { wanted, positions: reached };
        }),
      );
      this.steps.set(key, next);
    }
    return next;
  }

  /** The characters of a class, by the state they lead to. */
  cellsOf(chars: CharClass): readonly Cell[] {
    let cells = this.cells.get(chars);
    if (cells === undefined) {
      const usual = this.sort(chars.table);
      cells = [...usual].map(([state, members]) => ({
        state,
        chars: members,
        weight: members.length,
      }));
      // Other characters are for what those of the class do not lead to.
      const others = new Set(chars.spare);
      for (const { positions } of this.conditions) {
        for (const { node } of positions.values()) {
          if (node.chars.width !== chars.width) continue;
          for (const char of node.chars.table) {
            if (chars.accepts(char)) others.add(char);
          }
        }
      }
      const weight = RARE * chars.table.length;
      for (const [state, members] of this.sort(others)) {
        if (!usual.has(state)) cells.push({ state, chars: members, weight });
      }
      this.cells.set(chars, cells);
    }
    return cells;
  }

  private sort(chars: Iterable<string>): Map<State, string[]> {
    const sorted = new Map<State, string[]>();
    for (const char of chars) {
      const state = this.after(char);
      if (state === null) continue;
      const members = sorted.get(state);
      if (members) members.push(char);
      else sorted.set(state, [char]);
    }
    return sorted;
  }
}
