/**
 * Intersections. An input has to suit every option, so drawing each option on
 * its own and merging the results only works when they have nothing in common:
 * the options are combined into ONE schema whenever their types allow it, and
 * otherwise the values of one are tried on the others.
 */
import * as v from "valibot";
import { eligibleOptions } from "./choices.ts";
import { getFakeGenerator } from "./fake.ts";
import { type Compile, type Compiler, FAILED, run } from "./plan.ts";
import { pickOne } from "./random.ts";
import { heightOf, isRecursive } from "./recursion.ts";
import {
  type AnySchema,
  CHOICES,
  COLLECTIONS,
  domainOf,
  entryNames,
  isAltering,
  isOmittable,
  layoutOf,
  lazyTarget,
  NARROWING,
  OBJECTS,
  type PipeItem,
  PLAIN,
  TUPLES,
  WIDENING,
} from "./schema.ts";
import type { Key } from "./semantics.ts";
import {
  deepen,
  EMPTY_VALUES,
  failure,
  isPassedOver,
  isPlainObject,
  isTight,
  NO_EMPTY,
  recover,
  refusedBy,
  type State,
  succeed,
} from "./state.ts";
import { accepts } from "./validate.ts";

/** How often an intersection that accepts an empty value is empty. */
const EMPTY_SHARE = 0.2;

export const compileIntersect: Compile = (head, _items, compiler) => {
  const options = head.options as AnySchema[];
  const drawSelection = createDraw(options, compiler);
  let empties: readonly (null | undefined)[] | undefined;
  return {
    // How the outputs of the options merge is only known by parsing.
    proven: false,
    draw: (state, key, mode) => {
      if (options.length === 0) {
        throw failure(state, "intersect", "it has no option");
      }
      // The options have to accept the same one: it is not drawn from them.
      empties ??= EMPTY_VALUES.filter((value) => accepts(head, value));
      const allowed = empties.filter((value) => !refusedBy(mode, value));
      const isEmpty =
        allowed.length > 0 &&
        ((isTight(state) && heightOf(head, NO_EMPTY) > 0) ||
          state.random() < EMPTY_SHARE);
      if (allowed.length === 0) return drawSelection(state, key, true);
      const value = isEmpty ? FAILED : drawSelection(state, key, false);
      return value === FAILED ? pickOne(state.random, allowed) : value;
    },
  };
};

/** The schemas a value has to satisfy once every choice is made. */
interface Selection {
  readonly parts: readonly AnySchema[];
  /** One schema that stands for all of them, or null when none can. */
  readonly combined: AnySchema | null;
}

/**
 * Draws a value that is not empty: other options of the choices are selected
 * for as long as those tried have no value in common. When none has, it throws
 * if a value is `required`, and returns {@link FAILED} otherwise.
 */
function createDraw(options: readonly AnySchema[], compiler: Compiler) {
  const excludes = remember(exclude);
  const selectionOf = createStore(excludes);
  return (state: State, key: Key, required: boolean): unknown => {
    const { path, depth, nesting } = state;
    const { maxAttempts } = state.options;
    let last: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let blamed: object = options;
      let another = true;
      try {
        const selected = select(options, state, excludes);
        const selection = selectionOf(selected.parts);
        blamed = selection;
        another = selected.chosen;
        // The last one is tried whatever is known of it.
        if (
          another &&
          attempt < maxAttempts &&
          isPassedOver(state, selection)
        ) {
          continue;
        }
        if (selected.depth > 0) deepen(state, selected.depth);
        const value = drawParts(selection, selectionOf, state, (schema) =>
          run(compiler.plan(schema, state), state, key, NO_EMPTY),
        );
        state.depth = depth;
        succeed(state, selection);
        return value;
      } catch (error) {
        recover(error, state, blamed, { path, depth, nesting });
        last = error;
        if (!another) break;
      }
    }
    if (required) throw last;
    return FAILED;
  };
}

/** Schemas gone through before giving up on a selection. */
const MAX_STEPS = 200;

/** Replaces choices, wrappers and nested intersections by what they hold. */
function select(
  options: readonly AnySchema[],
  state: State,
  excludes: typeof exclude,
) {
  const parts = new Set<AnySchema>();
  const choices: AnySchema[] = [];
  const pending = [...options].reverse();
  /** Recursive lazy schemas gone through. */
  let depth = 0;
  let chosen = false;
  for (let step = 0; pending.length + choices.length > 0; step++) {
    if (step > MAX_STEPS) {
      throw failure(state, "intersect", "its options nest without end");
    }
    // Choices come last: the other parts rule some of their options out.
    if (pending.length === 0) {
      const open = choices
        .shift()
        .options.filter((option: AnySchema) =>
          [...parts].every((part) => !excludes(option, part)),
        );
      const eligible = eligibleOptions(open, state, NO_EMPTY);
      if (eligible.length === 0) {
        throw failure(state, "intersect", "its options exclude each other");
      }
      chosen = true;
      pending.push(pickOne(state.random, eligible));
      continue;
    }
    const schema = pending.pop();
    const { head } = layoutOf(schema);
    const { type } = head;
    if (getFakeGenerator(schema) !== null) parts.add(schema);
    else if (type === "intersect") {
      pending.push(...[...head.options].reverse());
    } else if (CHOICES.has(type)) choices.push(head);
    else if (WIDENING.has(type) || NARROWING.has(type)) {
      pending.push(head.wrapped);
    } else if (type === "lazy" && head.getter.length === 0) {
      const target = lazyTarget(head);
      if (isRecursive(head, target)) depth++;
      pending.push(target);
    } else parts.add(schema);
  }
  const telling = [...parts].filter(
    (part) => !UNINFORMATIVE.has(layoutOf(part).head.type),
  );
  return { parts: telling.length > 0 ? telling : [...parts], depth, chosen };
}

/** Schemas that tell nothing about the value: the final parse is their say. */
const UNINFORMATIVE = new Set(["any", "unknown", "custom"]);

/**
 * Whether no value satisfies both schemas, as far as their types tell: a pipe
 * may still refuse what they have in common.
 */
function exclude(one: AnySchema, other: AnySchema): boolean {
  // A fallback accepts anything.
  if (one.fallback !== undefined || other.fallback !== undefined) return false;
  const { head } = layoutOf(one);
  const { head: against } = layoutOf(other);
  if (OBJECTS.has(head.type) && OBJECTS.has(against.type)) {
    const shared = new Set(entryNames(against));
    return entryNames(head).some((name) => {
      if (!shared.has(name)) return false;
      const mine = head.entries[name];
      const its = against.entries[name];
      return !isOmittable(mine) && !isOmittable(its) && exclude(mine, its);
    });
  }
  if (PLAIN.has(head.type)) {
    if (PLAIN.has(against.type)) return head.type !== against.type;
    // An object schema without any required key accepts a date.
    if (isStructure(against)) {
      return (
        head.type !== "date" ||
        !OBJECTS.has(against.type) ||
        !entryNames(against).every((name) => isOmittable(against.entries[name]))
      );
    }
  } else if (PLAIN.has(against.type)) return exclude(other, one);
  return (
    refusesAll(head, domainOf(against)) || refusesAll(against, domainOf(head))
  );
}

function isStructure({ type }: AnySchema): boolean {
  return OBJECTS.has(type) || TUPLES.has(type) || COLLECTIONS.has(type);
}

/** Only answers for types that tell it without reading what they hold. */
function refusesAll(
  head: AnySchema,
  values: readonly unknown[] | null,
): boolean {
  if (values === null) return false;
  const tells =
    PLAIN.has(head.type) || isStructure(head) || domainOf(head) !== null;
  return tells && !values.some((value) => accepts(head, value));
}

/** {@link exclude}, once per pair. */
function remember(ask: typeof exclude): typeof exclude {
  const answers = new Map<AnySchema, Map<AnySchema, boolean>>();
  return (one, other) => {
    let known = answers.get(one);
    if (known === undefined) {
      known = new Map();
      answers.set(one, known);
    }
    let answer = known.get(other);
    if (answer === undefined) {
      answer = ask(one, other);
      known.set(other, answer);
    }
    return answer;
  };
}

/** Selections of one intersection that are kept. */
const MAX_KEPT = 64;

type Store = (parts: readonly AnySchema[]) => Selection;

/** One record per selection: the plan of a combined schema is costly. */
function createStore(excludes: typeof exclude): Store {
  const kept: Selection[] = [];
  return (parts) => {
    const known = kept.find(
      (entry) =>
        entry.parts.length === parts.length &&
        entry.parts.every((part, index) => part === parts[index]),
    );
    if (known !== undefined) return known;
    const selection = { parts, combined: combine(parts, excludes) };
    if (kept.length >= MAX_KEPT) kept.shift();
    kept.push(selection);
    return selection;
  };
}

/** What stands for parts that have no value in common. */
const NOTHING = v.never();

/** One schema that stands for all the parts, or null when none can. */
function combine(
  parts: readonly AnySchema[],
  excludes: typeof exclude,
): AnySchema | null {
  if (parts.length === 1) return parts[0];
  const heads = parts.map((part) => layoutOf(part).head);
  const [first] = heads;
  if (parts.some((part) => getFakeGenerator(part) !== null)) return null;
  const excluded = parts.some((part, index) =>
    parts.slice(0, index).some((earlier) => excludes(earlier, part)),
  );
  if (excluded) return NOTHING;
  if (heads.every(({ type }) => OBJECTS.has(type) || type === "record")) {
    return combineObjects(heads);
  }
  const items = parts.map((part) => layoutOf(part).items);
  // What a part transforms is not what the next one receives.
  if (items.some((pipe) => pipe.some(isAltering))) return null;
  if (heads.some(({ type }) => type !== first.type)) return null;
  if (first.type === "array") {
    return piped(v.array(meet(heads.map(({ item }) => item))), items.flat());
  }
  return PLAIN.has(first.type) ? piped(first, items.flat()) : null;
}

function piped(head: AnySchema, items: readonly PipeItem[]): AnySchema {
  return v.pipe(head, ...(items as unknown as []));
}

/** The schema of a value every one of `schemas` accepts. */
function meet(schemas: readonly AnySchema[]): AnySchema {
  const distinct = [...new Set(schemas)];
  return distinct.length === 1 ? distinct[0] : v.intersect(distinct);
}

/** null: a strict object refuses the entries of another part. */
function combineObjects(heads: readonly AnySchema[]): AnySchema | null {
  const objects = heads.filter(({ type }) => type !== "record");
  const records = heads.filter(({ type }) => type === "record");
  if (objects.length === 0) {
    return v.record(
      meet(records.map(({ key }) => key)),
      meet(records.map(({ value }) => value)),
    );
  }
  // Any name may be one of an entry, those of Object.prototype included.
  const entries: Record<string, AnySchema> = Object.create(null);
  const names = objects.map((object) => new Set(entryNames(object)));
  for (const name of new Set(objects.flatMap(entryNames))) {
    const declaring = objects.filter((_, index) => names[index]!.has(name));
    const others = objects.filter((object) => !declaring.includes(object));
    const declared = declaring.map((object) => object.entries[name]);
    // Only those that declare it can miss it.
    const omittable = declared.every(isOmittable);
    if (others.some(({ type }) => type === "strict_object")) {
      if (omittable) continue;
      return null;
    }
    const met = meet([
      ...records.map(({ value }) => value),
      ...others.flatMap(({ rest }) => rest ?? []),
      ...declared,
    ]);
    entries[name] = omittable && !isOmittable(met) ? v.exactOptional(met) : met;
  }
  return v.object(entries);
}

function drawParts(
  { parts, combined }: Selection,
  selectionOf: Store,
  state: State,
  draw: (schema: AnySchema) => unknown,
): unknown {
  if (combined === NOTHING) {
    throw failure(state, "intersect", "its options exclude each other");
  }
  if (combined !== null) return draw(combined);
  const faked = parts.filter((part) => getFakeGenerator(part) !== null);
  const others = parts.filter((part) => !faked.includes(part));
  if (faked.length > 0 && others.length > 0) {
    const values = [
      drawParts(selectionOf(others), selectionOf, state, draw),
      ...faked.map(draw),
    ];
    if (values.every(isPlainObject)) return Object.assign({}, ...values);
  }
  // The values of one part may suit the others: the parse tells, and another
  // one is tried when they do not.
  return draw(pickOne(state.random, parts));
}
