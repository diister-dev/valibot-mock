/**
 * Checks that link several fields: a password and its confirmation, a start
 * and an end, a total and its lines. Drawing them anew meets most only by
 * luck, so the refused value is edited until its schema accepts it: each
 * strategy below makes one edit after another to the fields the check reads,
 * and the parse of the whole judges them.
 */
import { DAY, readIso, writeLike } from "./dates.ts";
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
  omit,
  stageOf,
  watch,
} from "./links.ts";
import { attempt, FAILED, isValid, MAX_REFUSALS, type Plan } from "./plan.ts";
import { UNNAMED } from "./semantics.ts";
import { ABSENT, assign, MAY_OMIT, NO_EMPTY, type State } from "./state.ts";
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
/** Edits tried on one refused draw. */
const MAX_EDITS = 50;
/** Refused draws in a row, none of them helped by an edit, before the last. */
const MAX_BARREN = 10;
/**
 * What edits may cost before the last draw to be edited: each counts for the
 * fields it depends on.
 */
const MAX_COST = 20_000;
/**
 * What the repairs of the nodes below may cost: past that, they are drawn once
 * more, for the last time.
 */
const MAX_BELOW = 5_000;

/** What is left for the repairs of one node, and of those below it. */
export interface Budget {
  barren: number;
  cost: number;
  below: number;
}

export const createBudget = (): Budget => ({
  barren: MAX_BARREN,
  cost: MAX_COST,
  below: MAX_BELOW,
});

/** How many draws of a value are refused before one is edited. */
export function patienceOf(plan: Plan, { memory, options }: State): number {
  const isPatient = (memory.refused.get(plan) ?? 0) < MAX_PATIENT;
  return isPatient ? Math.min(PATIENCE, options.maxAttempts) - 1 : 0;
}

/**
 * Edits `value`, a refused draw of a plan, until its schema accepts it. What a
 * hook supplied is left as it is. When it returns false, the value is not to
 * be used.
 */
export function repair(
  plan: Plan,
  state: State,
  value: unknown,
  patience: number,
  budget: Budget,
): boolean {
  budget.barren--;
  if (!isHolder(value)) return false;
  const { path, refusal } = state;
  const redraws = patience === 0 ? 1 : REDRAWS;
  const isRepaired = edit(plan, state, value, redraws, budget);
  state.path = path;
  // A value copied from another field may hold more than its schema keeps.
  if (isRepaired) state.foreign = true;
  // The error to report is that of the draw, not that of an edit.
  else state.refusal = refusal;
  return isRepaired;
}

function edit(
  plan: Plan,
  state: State,
  value: object,
  redraws: number,
  budget: Budget,
): boolean {
  const { path } = state;
  const trace = state.trace!;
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
      state,
      trace,
      value,
      current.issue!,
      current.reads,
    );
    const changes: Change[] = [];
    const tools = createTools(state, changes, budget);
    for (const _ of edits(links, tools, redraws)) {
      budget.cost -= links.fields.length;
      state.spent += links.fields.length;
      if (--left < 0) return false;
      if (++state.refusals > MAX_REFUSALS) return false;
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
        if (next.stage > current.stage) budget.barren = MAX_BARREN;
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

function indexBy<T>(
  all: readonly T[],
  keyOf: (one: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const one of all) {
    const key = keyOf(one);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [one]);
    else group.push(one);
  }
  return groups;
}

const groupBy = <T>(all: readonly T[], keyOf: (one: T) => string) => [
  ...indexBy(all, keyOf).values(),
];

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

function createTools(state: State, changes: Change[], budget: Budget): Tools {
  const { random } = state;
  const trace = state.trace!;
  const put = ({ holder, name }: Field, value: unknown) => {
    if (value === ABSENT) {
      delete holder[name];
      omit(trace, holder, name);
    } else assign(holder, name, value);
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
      const { path, drawn } = field;
      const { plan, key, mode } = drawn!;
      if (budget.below < 0 && isHolder(contentOf(field))) return false;
      state.path = path;
      const { spent } = state;
      const value = attempt(
        plan,
        state,
        named ? key : UNNAMED,
        filled ? NO_EMPTY : mode,
      );
      budget.below -= state.spent - spent;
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
  { fields, followersOf }: Links,
  { redraw }: Tools,
  changes: Change[],
): boolean {
  const { length } = changes;
  const known = new Set(fields.map(({ path }) => path));
  // Goes through the changes that it makes too.
  for (const { field } of changes) {
    for (const follower of field === undefined ? [] : followersOf(field)) {
      if (known.has(follower.path)) continue;
      known.add(follower.path);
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
  yield* align(links, tools);
  yield* addUp(links, tools);
  yield* derive(links, tools);
  yield* refer(links, tools);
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

/** One that requires the others: none is left empty. */
function* fill({ free }: Links, { pick, redraw, write }: Tools): Edits {
  const filled = free
    .filter((field) => kindOf(contentOf(field)) === EMPTY)
    .map((field) => redraw(field, { filled: true }));
  if (filled.includes(true)) yield;
  // Or one that wants a single one of them.
  const loose = free.filter(({ drawn }) => (drawn!.mode & MAY_OMIT) !== 0);
  if (loose.length < 2) return;
  const kept = pick(loose);
  if (redraw(kept, { filled: true })) {
    write(loose, (field) => (field === kept ? undefined : ABSENT));
    yield;
  }
}

/** Draws before an item is given up for being like another. */
const MAX_TWINS = 20;

/** Unique items: others in place of the duplicates, or none. */
function* tellApart(
  { fields, free, lists, isFixed }: Links,
  { redraw, resize }: Tools,
): Edits {
  const changeable = new Set(free);
  for (const list of lists) {
    const start = list.path === "" ? 0 : list.path.length + 1;
    const rows = indexBy(fields, ({ path }) =>
      path.startsWith(list.path) ? path.slice(start).split(".", 1)[0]! : "",
    );
    const seen = new Set<string>();
    let isChanged = false;
    const isKept = list.items.map((_, index) => {
      const row = rows.get(String(index)) ?? [];
      const loose = row.filter((field) => changeable.has(field));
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

/** As many values as labels: every array cut to the shortest one. */
function* align({ lists, isFixed }: Links, { resize }: Tools): Edits {
  // Those that hold others are not compared with them.
  const leaves = lists.filter(
    ({ path }) => !lists.some((other) => above(other.path).includes(path)),
  );
  const length = Math.min(...leaves.map(({ items }) => items.length));
  const longer = leaves.filter(({ items }) => items.length > length);
  if (longer.length === 0 || longer.some(({ path }) => isFixed(path))) return;
  for (const list of longer) resize(list, list.items.slice(0, length));
  yield;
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
  const near = indexBy(links.fields, ({ within }) => within);
  const lines = groupBy(numbers, ({ within }) => within);
  // The number of items, in all the lists of one sort, or the index of one.
  const sorts = groupBy(links.lists, ({ path }) =>
    path.replace(/\b\d+\b/g, EVERY),
  );
  const counts = sorts.flatMap((lists) => {
    const count = sum(lists.map(({ items }) => items.length));
    return [count, Math.floor(random() * count)];
  });
  const beside = indexBy(links.lists, ({ path }) => above(path).at(-1) ?? path);
  for (const group of patterns.slice(0, MAX_SUMMED)) {
    // On every line at once, each from the numbers of the same line.
    const totals = group.map((field) => [
      ...(beside.get(field.within) ?? []).map(({ items }) => items.length),
      ...counts,
      ...durations(near.get(field.within)!),
      ...totalsOf(field, lines),
    ]);
    for (let i = 0; i < totals[0]!.length; i++) {
      const isNew = (line: number[]) =>
        Number.isFinite(line[i]) && line.indexOf(line[i]!) === i;
      if (!totals.some(isNew)) continue;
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

/** Terms whose sign is also tried reversed, and that may be a share. */
const MAX_SIGNED = 3;

/** The time between the first two instants, in days, hours and minutes. */
function durations(fields: readonly Field[]): number[] {
  const [from, to] = fields.map(contentOf).flatMap((one) => {
    const time = one instanceof Date ? one.getTime() : readIso(String(one));
    return time === undefined ? [] : [time];
  });
  if (from === undefined || to === undefined) return [];
  return [DAY, DAY / 24, DAY / 1440].flatMap((unit) => {
    const count = Math.abs(to - from) / unit;
    return [Math.round(count), Math.ceil(count), Math.floor(count)];
  });
}

/** What a number may be, computed from the others. */
function totalsOf(field: Field, all: readonly (readonly Field[])[]): number[] {
  const isNear = ([one]: readonly Field[]) => one!.within === field.within;
  const terms = all
    .find(isNear)!
    .filter((other) => other !== field)
    .map(numberOf);
  const lines = isRepeated(field)
    ? []
    : all.filter((line) => !isNear(line)).map((line) => line.map(numberOf));
  const totals: number[] = [];
  if (terms.length + lines.flat().length > 1) {
    if (terms.length > 1) totals.push(product(terms));
    // `price * quantity` on each line, or a single number.
    const bases = [sum(lines.map(product)), sum(lines.flat())];
    const signings = 2 ** Math.min(terms.length, MAX_SIGNED);
    for (let signs = 0; signs < signings; signs++) {
      const signed = terms.map((one, i) => ((signs >> i) & 1 ? -one : one));
      totals.push(...bases.map((base) => base + sum(signed)));
    }
    // A share of the others, as a fraction or in percents, added or taken off.
    const shares = terms.length > 1 ? terms.slice(0, MAX_SIGNED) : [];
    for (const [i, share] of shares.entries()) {
      const isShare = share > 0 && share <= 100;
      const rate = isShare ? share / (share < 1 ? 1 : 100) : Number.NaN;
      const base = product(terms.filter((_, other) => other !== i));
      totals.push(base * (1 - rate), base * (1 + rate), base * rate);
    }
  }
  // In cents first, then as the floating point has it.
  return totals.flatMap((total) => [Math.round(total * 100) / 100, total]);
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

/** The value that many hours, days or units away, after what it counts in. */
function moved(value: unknown, hours: number, units: number): unknown {
  const time = (hours * DAY) / 24;
  if (value instanceof Date) return new Date(value.getTime() + time);
  if (typeof value === "number") return value + units;
  if (typeof value === "bigint") return value + BigInt(units);
  const from = typeof value === "string" ? readIso(value) : undefined;
  if (from === undefined) return undefined;
  const text = value as string;
  return writeLike(text, from + (text.length > 10 ? time : units * DAY));
}

/**
 * Ways to make a value from another one: a duration has a least length or a
 * largest one, and a confirmation has none.
 */
function derivations(random: () => number): ((source: unknown) => unknown)[] {
  // From 1 to 8, the smaller the likelier.
  const small = 8 ** random();
  const units = random() < 0.5 ? 1 : Math.floor(small);
  const large = 400 + Math.floor(random() * 100);
  const distances = [
    [Math.floor(small * 4) / 4, units],
    [large * 24, large * 3],
  ] as const;
  return [
    ...distances.flatMap(([hours, units]) =>
      [1, -1].map(
        (sign) => (source: unknown) =>
          moved(source, sign * hours, sign * units),
      ),
    ),
    (source) => copyDates(source),
  ];
}

/** An end from its start, a confirmation, a reference to an item of a list. */
function* derive(
  { fields, targets }: Links,
  { random, pick, write }: Tools,
): Edits {
  const patterns = groupBy(fields, ({ pattern }) => pattern).map((sources) => ({
    sources,
    near: new Map(sources.map((source) => [source.within, source])),
  }));
  // Rather a single field than many.
  const groups = groupBy(targets, ({ pattern }) => pattern).sort(
    ([a], [b]) => Number(isRepeated(a!)) - Number(isRepeated(b!)),
  );
  for (const derivation of derivations(random)) {
    for (const group of groups) {
      for (const { sources, near } of patterns) {
        if (sources[0]!.pattern === group[0]!.pattern) continue;
        const isChanged = write(group, (field) => {
          const source = contentOf(near.get(field.within) ?? pick(sources));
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

/** The items of several lists referring to one: those of an item differ. */
function* refer({ fields, targets }: Links, { random, write }: Tools): Edits {
  for (const sources of groupBy(fields, ({ pattern }) => pattern)) {
    const [first] = sources;
    const kind = kindOf(contentOf(first!));
    const others = targets.filter(
      (field) =>
        field.pattern !== first!.pattern && kindOf(contentOf(field)) === kind,
    );
    if (sources.length < 2 || others.length < 2 || kind === EMPTY) continue;
    const chosen = new Map<Field, Field>();
    for (const row of groupBy(others, ({ within }) => within)) {
      const start = Math.floor(random() * sources.length);
      for (const [i, field] of row.entries()) {
        chosen.set(field, sources[(start + i) % sources.length]!);
      }
    }
    if (write(others, (field) => copyDates(contentOf(chosen.get(field)!)))) {
      yield;
    }
  }
}
