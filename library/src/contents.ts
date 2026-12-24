/**
 * Array actions about the items rather than their number. Drawing whole
 * arrays until one passes `everyItem` fails as soon as it holds a few items:
 * each item is drawn until it suits instead.
 *
 * The parse of the array stays the judge: this only makes it likely to pass.
 */
import { type AnySchema, isAltering, type PipeItem } from "./schema.ts";
import { isIdentity } from "./identity.ts";
import { type Key, UNNAMED } from "./semantics.ts";
import { failure, type State } from "./state.ts";

type Predicate = (item: unknown, index: number, array: unknown[]) => unknown;

export interface Contents {
  /** Refuses an item given those already there, itself included. */
  accepts: Predicate[];
  /** Each must hold for one item at least. */
  requires: Predicate[];
  /** Values that must be among the items. */
  includes: unknown[];
  needsItem: boolean;
}

/**
 * Reads the actions that apply to the drawn items: none when parsing changes
 * the items, as the actions see what the parse returns.
 */
export function readContents(
  items: readonly PipeItem[],
  itemSchema: AnySchema,
): Contents | null {
  const accepts: Predicate[] = [];
  const requires: Predicate[] = [];
  const includes: unknown[] = [];
  for (const item of items) {
    if (isAltering(item)) break;
    const { type, requirement } = item;
    if (type === "every_item" || type === "check_items") {
      accepts.push(requirement as Predicate);
    } else if (type === "excludes") {
      accepts.push((value) => value !== requirement);
    } else if (type === "some_item") requires.push(requirement as Predicate);
    else if (type === "includes") includes.push(requirement);
  }
  const needsItem = requires.length + includes.length > 0;
  return (needsItem || accepts.length > 0) && isIdentity(itemSchema)
    ? { accepts, requires, includes, needsItem }
    : null;
}

/** Draws `length` items into `result`, or fewer when no other one suits. */
export function fillContents(
  { accepts, requires, includes }: Contents,
  result: unknown[],
  length: number,
  state: State,
  key: Key,
  draw: (index: number, key: Key) => unknown,
): void {
  const suits = (item: unknown, index: number) => {
    result[index] = item;
    const suited = accepts.every((predicate) =>
      holds(predicate, item, index, result),
    );
    if (!suited) result.length = index;
    return suited;
  };
  for (let index = 0; index < length; index++) {
    drawUntil(state, key, (under) => suits(draw(index, under), index));
  }
  // Placed at distinct positions, so that one does not undo another.
  const offset = Math.floor(state.random() * length);
  let placed = 0;
  const position = () => (offset + placed++) % length;
  for (const value of includes) {
    if (!result.includes(value)) result[position()] = value;
  }
  for (const predicate of requires) {
    if (result.some((item, i) => holds(predicate, item, i, result))) continue;
    const index = position();
    drawUntil(state, key, (under) => {
      result[index] = draw(index, under);
      return holds(predicate, result[index], index, result);
    });
  }
}

function drawUntil(state: State, key: Key, draw: (key: Key) => boolean): void {
  const { maxAttempts } = state.options;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // The predicate may refuse whatever the name of the array suggests.
    if (draw(attempt < maxAttempts / 2 ? key : UNNAMED)) return;
  }
  throw failure(state, "array", "no item satisfies the checks of the array");
}

/** A predicate of the user's may throw on a value it does not expect. */
function holds(
  predicate: Predicate,
  item: unknown,
  index: number,
  array: unknown[],
): boolean {
  try {
    return Boolean(predicate(item, index, array));
  } catch {
    return false;
  }
}
