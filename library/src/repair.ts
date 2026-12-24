/**
 * Checks that link several fields: a password and its confirmation, a start
 * and an end, a total and its lines. Drawing them anew meets most only by
 * luck, so the refused value is edited until its schema accepts it: each
 * strategy below makes one edit after another to the fields the check reads,
 * and the parse of the whole judges them.
 */
import {
  above,
  createLinks,
  EVERY,
  type Field,
  isHolder,
  type Issue,
  itemsOf,
  type Links,
  type List,
  sourcesOf,
  watch,
} from "./links.ts";
import {
  attempt,
  FAILED,
  ignoringNames,
  isValid,
  MAX_REFUSALS,
  namedDraws,
  type Plan,
} from "./plan.ts";
import { canBeMissing, emptyValuesOf } from "./recursion.ts";
import { WIDENING } from "./schema.ts";
import type { Key } from "./semantics.ts";
import { ABSENT, assign, NO_EMPTY, type State } from "./state.ts";
import { copyDates } from "./validate.ts";

/**
 * Refused draws before the first edit, then draws of the linked fields alone
 * before the edits that favour some values: a check that passes now and then
 * keeps the values chance gives it.
 */
const PATIENCE = 10;
const REDRAWS = 5;
/** Refusals in a row, over all the values of a generator, that make both 1. */
const MAX_PATIENT = 40;
/** Refused draws of one value that are edited. */
const MAX_REPAIRS = 2;
/** Edits tried on each of them. */
const MAX_EDITS = 50;
/** Draws edited in vain, in a row, after which only one per value is. */
const MAX_VAIN = 12;

/** What a generator remembers of a plan whose draws are refused. */
export interface Refused {
  refusals: number;
  vain: number;
}

/**
 * Edits `value`, the refused draw number `drawn` of a plan, until its schema
 * accepts it. What a hook supplied is left as it is. When it returns false,
 * the value is not to be used.
 *
 * Before the draws that ignore every name, those of the linked fields alone
 * are ignored: the check may refuse whatever they suggest.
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
  let record = refused.get(plan);
  if (record === undefined) {
    record = { refusals: 0, vain: 0 };
    refused.set(plan, record);
  }
  const isPatient = ++record.refusals <= MAX_PATIENT;
  const first = Math.min(isPatient ? PATIENCE : 1, state.options.maxAttempts);
  const last = first + (record.vain < MAX_VAIN ? MAX_REPAIRS : 1);
  const isUsual = drawn >= first && drawn < last;
  if (!isUsual && drawn !== namedDraws(state)) return false;
  const { path, refusal } = state;
  const redraws = {
    named: isPatient || !isUsual ? REDRAWS : 1,
    unnamed: isUsual ? 0 : 2 * REDRAWS,
  };
  const repaired = edit(plan, state, key, value, redraws);
  record.vain = repaired ? 0 : record.vain + 1;
  state.path = path;
  // The error to report is that of the draw, not that of an edit.
  if (!repaired) state.refusal = refusal;
  return repaired;
}

function edit(
  plan: Plan,
  state: State,
  key: Key,
  value: object,
  redraws: Redraws,
): boolean {
  const { path } = state;
  const pipe = itemsOf(plan.schema);
  let left = MAX_EDITS;
  let issues = issuesOf(state);
  let reads = watch(pipe, issues[0], value);
  const stageOf = (issue: Issue) => pipe.indexOf(sourcesOf(pipe, issue)[0]!);
  /**
   * Fewer checks refuse the value, or the first that does comes later, or it
   * went further. A field that no longer suits its own schema is no progress.
   */
  const isCloser = (next: readonly Issue[], seen: typeof reads) => {
    if (next.length === 0 || next.length > issues.length) return false;
    if (next.some((issue) => stageOf(issue) < 0)) return false;
    const gained = stageOf(next[0]!) - stageOf(issues[0]!);
    return (
      gained > 0 ||
      (gained === 0 &&
        (next.length < issues.length || seen.length > reads.length))
    );
  };
  for (let closer = true; closer && reads.length > 0; ) {
    closer = false;
    state.path = path;
    const links = createLinks(plan, state, key, value, issues[0]!, reads);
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
      const next = issuesOf(state);
      const seen = watch(pipe, next[0], value);
      closer = isCloser(next, seen);
      if (closer) {
        issues = next;
        reads = seen;
        break;
      }
      undo(changes, 0);
    }
  }
  return false;
}

function issuesOf({ refusal }: State): readonly Issue[] {
  return refusal !== null && "issues" in refusal
    ? (refusal.issues as readonly Issue[])
    : [];
}

/** A date written as `v.isoDate()`, `v.isoTimestamp()` and the like ask. */
const ISO_DATE = /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d{3})?)?Z?)?$/;

/** What only values alike have in common: "" for one that is not compared. */
function kindOf(value: unknown): string {
  if (value === ABSENT || value === undefined || value === null) return EMPTY;
  if (value instanceof Date) return "date";
  if (typeof value === "string") return ISO_DATE.test(value) ? "iso" : "string";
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
  set: (field: Field, value: unknown) => void;
  /**
   * Sets a new value: not an empty one if it is to be `filled`, and whatever
   * its name says if it is not to be `named`. False: none was found.
   */
  redraw: (
    field: Field,
    how?: { filled?: boolean; named?: boolean },
  ) => boolean;
  resize: (list: List, items: readonly unknown[]) => void;
}

type Edits = Generator<void, void, void>;

/** Draws of the fields alone, with and without what their names suggest. */
interface Redraws {
  named: number;
  unnamed: number;
}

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
  const set: Tools["set"] = (field, value) => {
    const { holder, name } = field;
    const old = contentOf(field);
    const put = (one: unknown) => {
      if (one === ABSENT) delete holder[name];
      else assign(holder, name, one);
    };
    changes.push({ undo: () => put(old), field });
    put(value);
  };
  return {
    random,
    pick: (from) => from[Math.floor(random() * from.length)]!,
    set,
    redraw: (field, { filled = false, named = true } = {}) => {
      state.path = field.path;
      const plan = compiler.plan(field.schema, state);
      const mode = filled ? NO_EMPTY : field.mode;
      state.link = field.link;
      const draw = () => attempt(plan, state, field.key, mode);
      const value = named ? draw() : ignoringNames(state, draw);
      state.link = null;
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
function* edits(links: Links, tools: Tools, redraws: Redraws): Edits {
  yield* reorder(links, tools);
  yield* drawAnew(links, tools, redraws.named, true);
  yield* drawAnew(links, tools, redraws.unnamed, false);
  yield* fillOrEmpty(links, tools);
  yield* tellApart(links, tools);
  yield* addUp(links, tools);
  yield* shift(links, tools);
  yield* align(links, tools);
  yield* copy(links, tools);
}

/** The fields all at once, then one of them, in turn. */
function* drawAnew(
  { named, free }: Links,
  { pick, redraw }: Tools,
  times: number,
  isNamed: boolean,
): Edits {
  if (free.length === 0) return;
  for (let i = 0; i < times; i++) {
    const some = i % 2 === 0 ? free : [pick(named.length > 0 ? named : free)];
    if (some.every((field) => redraw(field, { named: isNamed }))) yield;
  }
}

/** `start <= end`: the same values, sorted. */
function* reorder({ free }: Links, { set }: Tools): Edits {
  const sortable = free.filter(
    (field) => !["", EMPTY].includes(kindOf(contentOf(field))),
  );
  const everywhere = () => "";
  const orders: [Field[], (field: Field) => string][] = [
    [sortable, everywhere],
  ];
  if (sortable.some(isRepeated)) {
    // Within each item, from one item to the next, or through all of them.
    orders.unshift(
      [sortable, ({ within }) => within],
      [sortable, ({ pattern }) => pattern],
      [
        groupBy(sortable, ({ within }) => within).flatMap(asDeclared),
        everywhere,
      ],
    );
  }
  for (const [fields, scope] of orders) {
    const groups = groupBy(
      fields,
      (field) => `${kindOf(contentOf(field))} ${scope(field)}`,
    );
    for (const sign of [1, -1]) {
      let moved = false;
      for (const group of groups) {
        const values = group.map(contentOf) as number[];
        const sorted = [...values].sort(
          (a, b) => sign * (a < b ? -1 : a > b ? 1 : 0),
        );
        for (const [i, field] of group.entries()) {
          if (sorted[i] === values[i]) continue;
          set(field, sorted[i]);
          moved = true;
        }
      }
      if (moved) yield;
    }
  }
}

/** The fields of one holder, in the order of its keys. */
function asDeclared(row: Field[]): Field[] {
  const names = Object.keys(row[0]!.holder);
  return row.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));
}

/** One of several, all or none, one that requires another. */
function* fillOrEmpty({ free }: Links, { pick, set, redraw }: Tools): Edits {
  const isEmpty = (field: Field) => kindOf(contentOf(field)) === EMPTY;
  const emptyOf = ({ schema, mode }: Field) =>
    mode !== 0 && canBeMissing(schema)
      ? [ABSENT]
      : WIDENING.has(schema.type)
        ? emptyValuesOf(schema)
        : [];
  const optional = free.filter((field) => emptyOf(field).length > 0);
  if (optional.length === 0) return;
  const change = (field: Field, filled: boolean) => {
    if (isEmpty(field) !== filled) return false;
    if (filled) return redraw(field, { filled: true });
    set(field, emptyOf(field)[0]);
    return true;
  };
  const start = optional.indexOf(pick(optional));
  const turned = [...optional.slice(start), ...optional.slice(0, start)];
  for (const field of turned) if (change(field, isEmpty(field))) yield;
  const choices: ((field: Field) => boolean)[] = [
    () => true,
    ...turned.map((one) => (field: Field) => field === one),
    () => false,
  ];
  for (const isFilled of choices) {
    const changed = turned.filter((field) => change(field, isFilled(field)));
    if (changed.length > 0) yield;
  }
}

/** Draws before an item is given up for being like another. */
const MAX_TWINS = 20;

/** Unique items: others in place of the duplicates, or none. */
function* tellApart(
  { fields, free, lists, isFixed }: Links,
  { redraw, resize }: Tools,
): Edits {
  const changing = new Set(free);
  for (const list of lists) {
    const prefix = list.path === "" ? "" : `${list.path}.`;
    const rows = list.items.map((): Field[] => []);
    for (const field of fields) {
      if (!field.path.startsWith(prefix)) continue;
      rows[Number.parseInt(field.path.slice(prefix.length), 10)]?.push(field);
    }
    const textOf = (row: Field[]) =>
      row
        .map((field) => String(contentOf(field)))
        .join("\n")
        .toLowerCase();
    const seen = new Set<string>();
    let changed = false;
    const kept = list.items.map((_, index) => {
      const row = rows[index]!;
      const loose = row.filter((field) => changing.has(field));
      let tries = 0;
      while (seen.has(textOf(row)) && loose.length > 0 && tries < MAX_TWINS) {
        tries++;
        changed = true;
        if (!loose.every((field) => redraw(field))) break;
      }
      const isTwin = row.length > 0 && seen.has(textOf(row));
      seen.add(textOf(row));
      return !isTwin;
    });
    if (kept.includes(false) && !isFixed(list.path)) {
      changed = true;
      resize(
        list,
        list.items.filter((_, index) => kept[index]),
      );
    }
    if (changed) yield;
  }
}

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const product = (values: readonly number[]) =>
  values.reduce((a, b) => a * b, 1);

/** Terms whose sign is also tried reversed. */
const MAX_SIGNED = 3;
/** Totals that checks write out: shares of 100 %, or of one. */
const TOTALS = [100, 1];

/** A total, given its terms, then terms given their total. */
function* addUp(links: Links, tools: Tools): Edits {
  const { fields, free, targets } = links;
  const isNumber = (field: Field) => kindOf(contentOf(field)) === "number";
  const numbers = fields.filter(isNumber);
  const groups = groupBy(targets.filter(isNumber), ({ pattern }) => pattern);
  const lines = new Map(
    groupBy(numbers, ({ within }) => within).map((line) => [
      line[0]!.within,
      line,
    ]),
  );
  for (const group of groups) {
    // On every line at once, each from the numbers of the same line.
    const totals = group.map((field) => {
      const near = isRepeated(field) ? lines.get(field.within)! : numbers;
      return totalsOf(field, near, links, tools);
    });
    for (let i = 0; i < totals[0]!.length; i++) {
      let changed = false;
      for (const [index, field] of group.entries()) {
        const total = totals[index]![i];
        if (total === undefined || total === contentOf(field)) continue;
        tools.set(field, total);
        changed = true;
      }
      if (changed) yield;
    }
  }
  const changing = new Set(free);
  const given = numbers.filter((field) => !changing.has(field)).map(numberOf);
  const single = groups.filter(([field]) => !isRepeated(field!)).flat();
  const many = groups.filter(([field]) => isRepeated(field!));
  for (const group of [single, ...many]) {
    const others = many.filter((other) => other !== group);
    const sums = others.map((other) => sum(other.map(numberOf)));
    for (const total of group.length > 1
      ? [...given, ...sums, ...TOTALS]
      : []) {
      if (share(group, total, tools)) yield;
    }
  }
}

const numberOf = (field: Field) => contentOf(field) as number;

/** What a number may be, computed from the others. */
function totalsOf(
  field: Field,
  numbers: readonly Field[],
  { lists }: Links,
  { random }: Tools,
): number[] {
  const others = numbers.filter((other) => other !== field);
  const isTerm = (other: Field) => other.within === field.within;
  const terms = others.filter(isTerm).map(numberOf);
  const lines = groupBy(
    others.filter((other) => !isTerm(other)),
    ({ within }) => within,
  ).map((line) => line.map(numberOf));
  // The number of items, or the index of one.
  const totals = lists.flatMap(({ items: { length } }) => [
    length,
    Math.floor(random() * length),
  ]);
  if (others.length > 1) {
    if (terms.length > 1) totals.push(product(terms));
    // `price * quantity` on each line, or a single number.
    const bases = [sum(lines.map(product)), sum(lines.flat())];
    for (
      let signs = 0;
      signs < 2 ** Math.min(terms.length, MAX_SIGNED);
      signs++
    ) {
      const signed = sum(
        terms.map((one, i) => ((signs >> i) & 1 ? -one : one)),
      );
      totals.push(...bases.map((base) => base + signed));
    }
  }
  const cents = totals.map((total) => Math.round(total * 100) / 100);
  return [...new Set([...totals, ...cents])];
}

/** Splits a total at random, in whole numbers when it is large enough. */
function share(
  fields: readonly Field[],
  total: number,
  { random, set }: Tools,
): boolean {
  const units = total >= fields.length && Number.isInteger(total) ? 1 : 100;
  let left = Math.floor(total * units);
  if (left < fields.length) return false;
  let given = 0;
  for (const [i, field] of fields.entries()) {
    const after = fields.length - i - 1;
    // Twice the average at most: the first ones would take it all.
    const most = Math.min(left - after, Math.ceil((2 * left) / (after + 1)));
    const part = 1 + Math.floor(random() * most);
    const value = after === 0 ? total - given : part / units;
    set(field, value);
    given += value;
    left -= part;
  }
  return true;
}

const HOUR = 3_600_000;
/** A value at some distance: `size` is between 0 and 1, 0 for the least. */
function moved(value: unknown, size: number, sign: number): unknown {
  const time = sign * (Math.ceil(size * 30) * 24 * HOUR || HOUR);
  if (value instanceof Date) return new Date(value.getTime() + time);
  if (typeof value === "number") {
    const most = Math.max(10, Math.abs(value));
    return value + sign * (Math.ceil(size * most) || 1);
  }
  if (typeof value === "bigint") {
    return value + BigInt(sign * (Math.ceil(size * 100) || 1));
  }
  if (typeof value !== "string" || kindOf(value) !== "iso") return undefined;
  const isUtc = value.endsWith("Z");
  const date = new Date(isUtc || value.length === 10 ? value : `${value}Z`);
  date.setTime(date.getTime() + time);
  if (Number.isNaN(date.getTime())) return undefined;
  const length = value.length - (isUtc ? 1 : 0);
  return date.toISOString().slice(0, length) + (isUtc ? "Z" : "");
}

/** A pattern to change, given the values of another one. */
function pairsOf({ fields, targets }: Links): [Field[], Field[]][] {
  const sources = groupBy(fields, (field) => field.pattern);
  // Rather a single field than many.
  const single = targets.filter((field) => !isRepeated(field));
  const many = groupBy(targets.filter(isRepeated), (field) => field.pattern);
  return [...single.map((field) => [field]), ...many].flatMap((target) =>
    sources
      .filter(([source]) => source!.pattern !== target[0]!.pattern)
      .map((source): [Field[], Field[]] => [target, source]),
  );
}

/** An end that follows a given start, at a small distance from it. */
function* shift(links: Links, { random, set }: Tools): Edits {
  const pairs = pairsOf(links);
  for (const size of [random(), 0]) {
    for (const [targets, sources] of pairs) {
      for (const sign of [1, -1]) {
        let changed = false;
        for (const field of targets) {
          const source = contentOf(
            sources.find(({ within }) => within === field.within) ??
              sources[0]!,
          );
          if (kindOf(source) !== kindOf(contentOf(field))) continue;
          const value = moved(source, size, sign);
          if (value === undefined) continue;
          set(field, value);
          changed = true;
        }
        if (changed) yield;
      }
    }
  }
}

/** As many answers as questions, or rows of the same length. */
function* align({ lists, isFixed }: Links, { resize }: Tools): Edits {
  const depthOf = ({ path }: List) => `${above(path).length}`;
  let changed = false;
  for (const group of groupBy(lists, depthOf)) {
    const length = Math.min(...group.map(({ items }) => items.length));
    for (const list of group) {
      if (list.items.length === length || isFixed(list.path)) continue;
      resize(list, list.items.slice(0, length));
      changed = true;
    }
  }
  if (changed) yield;
}

/** A confirmation, or a reference to one of the items of a list. */
function* copy(links: Links, { pick, set }: Tools): Edits {
  for (const [targets, sources] of pairsOf(links)) {
    const kinds = new Set([EMPTY, kindOf(contentOf(sources[0]!))]);
    if (kinds.size === 1 || !kinds.has(kindOf(contentOf(targets[0]!))))
      continue;
    for (const field of targets)
      set(field, copyDates(contentOf(pick(sources))));
    yield;
  }
  // The same value for all the items of a list.
  for (const group of groupBy(links.free, (field) => field.pattern)) {
    if (group.length < 2) continue;
    const value = contentOf(pick(group));
    if (kindOf(value) === EMPTY) continue;
    for (const field of group) set(field, copyDates(value));
    yield;
  }
}
