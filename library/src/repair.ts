/**
 * Checks that link several fields: a password and its confirmation, a start
 * and an end, a total and its lines. Drawing them anew meets most only by
 * luck, so the refused value is edited until its schema accepts it: each
 * strategy below makes one edit after another to the fields the check reads,
 * and the parse of the whole judges them.
 */
import { DAY, readIso, writeLike } from "./dates.ts";
import {
  createLinks,
  EVERY,
  type Field,
  isHolder,
  type Issue,
  itemsOf,
  type Links,
  type List,
  stageOf,
  watch,
} from "./links.ts";
import { attempt, FAILED, isValid, MAX_REFUSALS, type Plan } from "./plan.ts";
import { canBeMissing, emptyValuesOf } from "./recursion.ts";
import { WIDENING } from "./schema.ts";
import { type Key, UNNAMED } from "./semantics.ts";
import { ABSENT, assign, NO_EMPTY, type State } from "./state.ts";
import { copyDates } from "./validate.ts";

/**
 * Refused draws before the first edit: a check that passes now and then keeps
 * the values chance gives it.
 */
const PATIENCE = 10;
/** Draws of the linked fields alone, before the edits that favour some values. */
const REDRAWS = 6;
/** Refusals in a row, over all the values of a generator, that make both 1. */
const MAX_PATIENT = 40;
/** Refused draws of one value that are edited. */
const MAX_REPAIRS = 2;
/** Edits tried on each of them. */
const MAX_EDITS = 50;

/**
 * Edits `value`, the refused draw number `drawn` of a plan, until its schema
 * accepts it. What a hook supplied is left as it is. When it returns false,
 * the value is not to be used.
 */
export function repair(
  plan: Plan,
  state: State,
  key: Key,
  value: unknown,
  drawn: number,
): boolean {
  if (!isHolder(value)) return false;
  const { refused } = state.memory;
  const refusals = (refused.get(plan) ?? 0) + 1;
  refused.set(plan, refusals);
  const isPatient = refusals <= MAX_PATIENT;
  const first = Math.min(isPatient ? PATIENCE : 1, state.options.maxAttempts);
  if (drawn < first || drawn >= first + MAX_REPAIRS) return false;
  const { path, refusal } = state;
  const redraws = isPatient ? REDRAWS : 1;
  const isRepaired = edit(plan, state, key, value, redraws);
  state.path = path;
  // The error to report is that of the draw, not that of an edit.
  if (!isRepaired) state.refusal = refusal;
  return isRepaired;
}

function edit(
  plan: Plan,
  state: State,
  key: Key,
  value: object,
  redraws: number,
): boolean {
  const { path } = state;
  const pipe = itemsOf(plan.schema);
  const look = () => {
    const { refusal } = state;
    const issues: readonly Issue[] =
      refusal !== null && "issues" in refusal ? refusal.issues : [];
    const [issue] = issues;
    return {
      issue,
      count: issues.length,
      stage: stageOf(pipe, issue),
      reads: watch(pipe, issue, value),
    };
  };
  let left = MAX_EDITS;
  let current = look();
  for (let isCloser = true; isCloser && current.reads.length > 0; ) {
    isCloser = false;
    state.path = path;
    const links = createLinks(
      plan.schema,
      state,
      key,
      value,
      current.issue!,
      current.reads,
    );
    const changes: Change[] = [];
    const tools = createTools(plan, state, changes);
    for (const _ of edits(links, tools, redraws)) {
      if (--left < 0 || ++state.refusals > MAX_REFUSALS) return false;
      if (isValid(plan, state, value)) {
        const from = changes.length;
        if (!follow(links, tools, changes)) return true;
        if (isValid(plan, state, value)) return true;
        undo(changes, from);
        return isValid(plan, state, value);
      }
      const next = look();
      // The first check to refuse the value comes later, went further, or is
      // followed by fewer of them.
      isCloser =
        next.stage > current.stage ||
        (next.stage === current.stage &&
          (next.count < current.count ||
            next.reads.length > current.reads.length));
      if (isCloser) {
        current = next;
        break;
      }
      undo(changes, 0);
    }
  }
  return false;
}

/** What only values alike have in common: "" for one that is not compared. */
function kindOf(value: unknown): string {
  if (value === ABSENT || value === undefined || value === null) return EMPTY;
  if (value instanceof Date) return "date";
  if (typeof value === "string") {
    return readIso(value) === undefined ? "string" : "iso";
  }
  return typeof value === "number" || typeof value === "bigint"
    ? typeof value
    : "";
}

const EMPTY = "empty";

const contentOf = ({ holder, name }: Field) =>
  Object.hasOwn(holder, name) ? holder[name] : ABSENT;

const isRepeated = ({ pattern }: Field) => pattern.includes(`.${EVERY}`);

function groupBy<T>(all: readonly T[], keyOf: (one: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const one of all) {
    const key = keyOf(one);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [one]);
    else group.push(one);
  }
  return [...groups.values()];
}

/** How a strategy acts on the value. Each edit made is followed by a yield. */
interface Tools {
  random: () => number;
  pick: <T>(from: readonly T[]) => T;
  /**
   * Gives each field what `contentFor` has for it, `undefined` standing for the
   * value it has. False: nothing changes.
   */
  write: (
    fields: readonly Field[],
    contentFor: (field: Field, index: number) => unknown,
  ) => boolean;
  /**
   * Draws a new value: not an empty one if it is to be `filled`, and whatever
   * its name says if it is not to be `named`. False: none was found.
   */
  redraw: (
    field: Field,
    how?: { filled?: boolean; named?: boolean },
  ) => boolean;
  resize: (list: List, items: readonly unknown[]) => void;
}

type Edits = Generator<void, void, void>;

/** One made to the value. */
interface Change {
  undo: () => void;
  /** Not set for a list. */
  field?: Field;
}

/** Undoes the latest changes, down to `count` of them. */
function undo(changes: Change[], count: number): void {
  while (changes.length > count) changes.pop()!.undo();
}

function createTools(
  { compiler }: Plan,
  state: State,
  changes: Change[],
): Tools {
  const { random } = state;
  const put = ({ holder, name }: Field, value: unknown) => {
    if (value === ABSENT) delete holder[name];
    else assign(holder, name, value);
  };
  const set = (field: Field, value: unknown) => {
    const old = contentOf(field);
    changes.push({ undo: () => put(field, old), field });
    put(field, value);
  };
  return {
    random,
    pick: (from) => from[Math.floor(random() * from.length)]!,
    write: (fields, contentFor) => {
      const { length } = changes;
      const values = fields.map(contentFor);
      for (const [i, field] of fields.entries()) {
        const value = values[i];
        if (value !== undefined && value !== contentOf(field)) {
          set(field, value);
        }
      }
      return changes.length > length;
    },
    redraw: (field, { filled = false, named = true } = {}) => {
      state.path = field.path;
      const plan = compiler.plan(field.schema, state);
      const mode = filled ? NO_EMPTY : field.mode;
      const value = attempt(plan, state, named ? field.key : UNNAMED, mode);
      if (value === FAILED) return false;
      set(field, value);
      return true;
    },
    resize: ({ items }, kept) => {
      const old = [...items];
      changes.push({ undo: () => items.splice(0, items.length, ...old) });
      items.splice(0, items.length, ...kept);
    },
  };
}

/**
 * Draws anew what follows from the fields changed and that no check reads: the
 * total of an amount, the email address of a name. False: there is nothing.
 */
function follow(
  { fields, isFixed }: Links,
  { redraw }: Tools,
  changes: Change[],
): boolean {
  const { length } = changes;
  const known = new Set(fields.map(({ path }) => path));
  // Goes through the changes that it makes too.
  for (const { field } of changes) {
    for (const follower of field?.followers() ?? []) {
      const { path } = follower;
      if (known.has(path) || isFixed(path)) continue;
      known.add(path);
      const content = contentOf(follower);
      if (kindOf(content) !== EMPTY && !isHolder(content)) redraw(follower);
    }
  }
  return changes.length > length;
}

/** Every edit worth a try, those that favour no value first. */
function* edits(links: Links, tools: Tools, redraws: number): Edits {
  yield* reorder(links, tools);
  yield* drawAnew(links, tools, true, redraws);
  yield* fill(links, tools);
  yield* tellApart(links, tools);
  yield* addUp(links, tools);
  yield* derive(links, tools);
  // The check may refuse whatever the names suggest.
  yield* drawAnew(links, tools, false, REDRAWS);
}

/** The fields all at once, then one of them, in turn. */
function* drawAnew(
  { free }: Links,
  { pick, redraw }: Tools,
  named: boolean,
  times: number,
): Edits {
  if (free.length === 0) return;
  for (let i = 0; i < times; i++) {
    const some = i % 2 === 0 ? free : [pick(free)];
    if (some.every((field) => redraw(field, { named }))) yield;
  }
}

/** `start <= end`: the same values, sorted. */
function* reorder({ free }: Links, { write }: Tools): Edits {
  const sortable = free.filter(
    (field) => !["", EMPTY].includes(kindOf(contentOf(field))),
  );
  const rows = groupBy(sortable, ({ within }) => within).flatMap(asDeclared);
  const orders: [Field[], (field: Field) => string][] = [
    // Within each item, from one item to the next, or through all of them.
    [sortable, ({ within }) => within],
    [sortable, ({ pattern }) => pattern],
    [rows, () => ""],
    [sortable, () => ""],
  ];
  for (const [fields, scopeOf] of sortable.some(isRepeated)
    ? orders
    : orders.slice(-1)) {
    const groups = groupBy(
      fields,
      (field) => `${kindOf(contentOf(field))} ${scopeOf(field)}`,
    );
    for (const sign of [1, -1]) {
      const sorted = groups.flatMap((group) =>
        (group.map(contentOf) as number[]).sort(
          (a, b) => sign * (a < b ? -1 : a > b ? 1 : 0),
        ),
      );
      if (write(groups.flat(), (_, i) => sorted[i])) yield;
    }
  }
}

/** The fields of one holder, in the order of its keys. */
function asDeclared(row: Field[]): Field[] {
  const names = Object.keys(row[0]!.holder);
  return row.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));
}

/** What a field is given to be empty, `undefined` when it cannot be. */
function emptyOf({ schema, mode }: Field): unknown {
  if (mode !== 0 && canBeMissing(schema)) return ABSENT;
  return WIDENING.has(schema.type) ? emptyValuesOf(schema)[0] : undefined;
}

/** One that requires others, one at least, one only: all are filled, or one. */
function* fill({ free }: Links, { random, write, redraw }: Tools): Edits {
  const optional = free.filter((field) => emptyOf(field) !== undefined);
  const start = Math.floor(random() * optional.length);
  const isEmpty = (field: Field) => kindOf(contentOf(field)) === EMPTY;
  const change = (filled: readonly Field[]) => {
    const isEmptied = write(optional, (field) =>
      filled.includes(field) || isEmpty(field) ? undefined : emptyOf(field),
    );
    const isFilled = filled
      .filter(isEmpty)
      .map((field) => redraw(field, { filled: true }));
    return isEmptied || isFilled.includes(true);
  };
  if (change(optional)) yield;
  for (const i of optional.keys()) {
    if (change([optional[(start + i) % optional.length]!])) yield;
  }
}

/** Draws before an item is given up for being like another. */
const MAX_TWINS = 20;

/** Unique items: others in place of the duplicates, or none. */
function* tellApart(
  { fields, free, lists, isFixed }: Links,
  { redraw, resize }: Tools,
): Edits {
  for (const list of lists) {
    const seen = new Set<string>();
    let isChanged = false;
    const isKept = list.items.map((_, index) => {
      const start = `${list.path === "" ? "" : `${list.path}.`}${index}.`;
      const isInside = ({ path }: Field) => `${path}.`.startsWith(start);
      const row = fields.filter(isInside);
      const loose = free.filter(isInside);
      const read = () =>
        row.map(contentOf).map(String).join("\n").toLowerCase();
      for (let i = 0; i < MAX_TWINS && loose.length > 0; i++) {
        if (!seen.has(read())) break;
        for (const field of loose) redraw(field);
        isChanged = true;
      }
      const isTwin = row.length > 0 && seen.has(read());
      seen.add(read());
      return !isTwin;
    });
    if (isKept.includes(false) && !isFixed(list.path)) {
      resize(
        list,
        list.items.filter((_, index) => isKept[index]),
      );
      isChanged = true;
    }
    if (isChanged) yield;
  }
}

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const product = (values: readonly number[]) =>
  values.reduce((a, b) => a * b, 1);
const numberOf = (field: Field) => contentOf(field) as number;

/** Targets that may be a total: it is rarely read among its terms. */
const MAX_SUMMED = 3;
/** Totals that checks write out: shares of 100 %, or of one. */
const TOTALS = [100, 1];

/** A total, given its terms, then terms given their total. */
function* addUp(links: Links, { random, write }: Tools): Edits {
  const isNumber = (field: Field) => kindOf(contentOf(field)) === "number";
  const numbers = links.fields.filter(isNumber);
  const targets = links.targets.filter(isNumber);
  const patterns = groupBy(targets, ({ pattern }) => pattern);
  for (const group of patterns.slice(0, MAX_SUMMED)) {
    // On every line at once, each from the numbers of the same line.
    const totals = group.map((field) =>
      totalsOf(field, numbers, links.lists, random),
    );
    for (let i = 0; i < totals[0]!.length; i++) {
      if (write(group, (_, index) => totals[index]![i])) yield;
    }
  }
  const wholes = groupBy(numbers, ({ pattern }) => pattern);
  const parts = (field: Field) => (isRepeated(field) ? field.pattern : "");
  for (const group of groupBy(targets, parts)) {
    if (group.length < 2) continue;
    const others = wholes.filter(([field]) => !group.includes(field!));
    for (const total of [
      ...others.map((o) => sum(o.map(numberOf))),
      ...TOTALS,
    ]) {
      const shares = split(total, group.length, random);
      if (write(group, (_, index) => shares[index])) yield;
    }
  }
}

/** Terms whose sign is also tried reversed. */
const MAX_SIGNED = 3;

/** What a number may be, computed from the others. */
function totalsOf(
  field: Field,
  numbers: readonly Field[],
  lists: readonly List[],
  random: () => number,
): number[] {
  const isNear = ({ within }: Field) => within === field.within;
  const others = numbers.filter((other) => other !== field);
  const terms = others.filter(isNear).map(numberOf);
  const lines = groupBy(
    isRepeated(field) ? [] : others.filter((other) => !isNear(other)),
    ({ within }) => within,
  ).map((line) => line.map(numberOf));
  // The number of items, or the index of one.
  const totals = lists.flatMap(({ items: { length } }) => [
    length,
    Math.floor(random() * length),
  ]);
  if (terms.length + lines.flat().length > 1) {
    if (terms.length > 1) totals.push(product(terms));
    // `price * quantity` on each line, or a single number.
    const bases = [sum(lines.map(product)), sum(lines.flat())];
    const signings = 2 ** Math.min(terms.length, MAX_SIGNED);
    for (let signs = 0; signs < signings; signs++) {
      const signed = terms.map((one, i) => ((signs >> i) & 1 ? -one : one));
      totals.push(...bases.map((base) => base + sum(signed)));
    }
  }
  // In cents first, then as the floating point has it.
  return [
    ...new Set(
      totals.flatMap((total) => [Math.round(total * 100) / 100, total]),
    ),
  ];
}

/** Splits a total at random, in whole numbers when it is large enough. */
function split(total: number, count: number, random: () => number): number[] {
  const unit = Number.isInteger(total) && total >= count ? 1 : 100;
  const parts: number[] = [];
  let left = total;
  for (let others = count - 1; others > 0; others--) {
    // Twice the average at most: the first ones would take it all.
    const most = (2 * left * unit) / (others + 1);
    const part = Math.max(1, Math.floor(random() * most)) / unit;
    parts.push(part);
    left -= part;
  }
  return [...parts, left];
}

/** The value at some distance of another one, on the side of `sign`. */
function moved(value: unknown, isFar: boolean, sign: number): unknown {
  const time = sign * (isFar ? 400 * DAY : DAY / 24);
  const units = sign * (isFar ? 1000 : 1);
  if (value instanceof Date) return new Date(value.getTime() + time);
  if (typeof value === "number") return value + units;
  if (typeof value === "bigint") return value + BigInt(units);
  const from = typeof value === "string" ? readIso(value) : undefined;
  return from && writeLike(value as string, from + time);
}

/**
 * Ways to make a value from another one: a duration has a least length or a
 * largest one, and a confirmation has none.
 */
const DERIVATIONS: readonly ((source: unknown) => unknown)[] = [
  (source) => moved(source, false, 1),
  (source) => moved(source, false, -1),
  (source) => moved(source, true, 1),
  (source) => moved(source, true, -1),
  (source) => copyDates(source),
];

/** An end from its start, a confirmation, a reference to an item of a list. */
function* derive({ fields, targets }: Links, { pick, write }: Tools): Edits {
  const patterns = groupBy(fields, ({ pattern }) => pattern);
  // Rather a single field than many.
  const groups = groupBy(targets, ({ pattern }) => pattern).sort(
    ([a], [b]) => Number(isRepeated(a!)) - Number(isRepeated(b!)),
  );
  for (const derivation of DERIVATIONS) {
    for (const group of groups) {
      for (const sources of patterns) {
        if (sources[0]!.pattern === group[0]!.pattern) continue;
        const isChanged = write(group, (field) => {
          const near = sources.find(({ within }) => within === field.within);
          const source = contentOf(near ?? pick(sources));
          const kind = kindOf(source);
          return kind !== EMPTY &&
            [EMPTY, kind].includes(kindOf(contentOf(field)))
            ? derivation(source)
            : undefined;
        });
        if (isChanged) yield;
      }
    }
  }
}
