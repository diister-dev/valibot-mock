/**
 * Character classes, decided by the JavaScript engine itself: a class is the
 * source text of one regex atom, and its members are whatever that text
 * matches. Escapes, negations, properties, set operations and case folding are
 * therefore never re-implemented here.
 */
import { ALPHANUMERICS } from "./random.ts";

/** One condition a character must meet. */
interface Matcher {
  readonly key: string;
  /** Set for a literal compared by equality. */
  readonly literal: string | null;
  readonly source: string;
  readonly flags: string;
  /** Members are code points (`u` or `v`) rather than UTF-16 units. */
  readonly unicode: boolean;
  scan: RegExp | null;
}

export interface CharClass {
  readonly key: string;
  readonly matchers: readonly Matcher[];
  /** Known members, without repetition. */
  readonly members: readonly string[];
  /** What a draw indexes into: `members`, readable ones repeated. */
  readonly table: readonly string[];
  /** UTF-16 units taken by every member. */
  readonly width: 1 | 2;
  /** `members` is the whole class, so an intersection needs no scan. */
  readonly complete: boolean;
}

const range = (lo: number, hi: number): number[] =>
  Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);

const textOf = (codes: readonly number[]): string => {
  let text = "";
  for (const code of codes) text += String.fromCodePoint(code);
  return text;
};

const PRINTABLE = textOf(range(0x20, 0x7e));
/** In the order of their codes. */
const ALNUM = [...ALPHANUMERICS].sort();
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/gu;

const MAX_MEMBERS = 128;

const visible = (lo: number, hi: number): string =>
  (textOf(range(lo, hi)).match(VISIBLE) ?? []).join("");

/**
 * Where to look for the members of a class that accepts no printable ASCII,
 * most readable first. Built on first use: most runs never need them.
 */
const CHUNKS: ReadonlyArray<{ astral: boolean; build: () => string }> = [
  { astral: false, build: () => "\n\r\t" },
  { astral: false, build: () => visible(0xa1, 0x17f) },
  { astral: true, build: () => visible(0x1f300, 0x1faff) },
  { astral: false, build: () => visible(0x180, 0xd7ff) },
  {
    // Low surrogates first, so that no pair forms within the text.
    astral: false,
    build: () =>
      textOf([
        ...range(0, 0x1f),
        ...range(0x7f, 0xd7ff),
        ...range(0xe000, 0xffff),
        ...range(0xdc00, 0xdfff),
        ...range(0xd800, 0xdbff),
      ]),
  },
  { astral: true, build: () => textOf(range(0x10000, 0x1ffff)) },
  { astral: true, build: () => textOf(range(0x20000, 0x323af)) },
  { astral: true, build: () => textOf(range(0xe0000, 0xe01ef)) },
  { astral: true, build: () => textOf(range(0xf0000, 0x10ffff)) },
];
const chunkTexts: Array<string | undefined> = [];
const chunkText = (index: number): string =>
  (chunkTexts[index] ??= CHUNKS[index]!.build());

/** The characters of `text` that meet every condition. */
function filter(text: string, matchers: readonly Matcher[]): string[] {
  let kept: string[] = [];
  let rest = text;
  for (const matcher of matchers) {
    if (matcher.literal !== null) {
      kept = rest.includes(matcher.literal) ? [matcher.literal] : [];
    } else {
      matcher.scan ??= new RegExp(matcher.source, `g${matcher.flags}`);
      // A `v` class may also match whole strings; those are not characters.
      kept = (rest.match(matcher.scan) ?? []).filter(
        (c) => c.length === 1 || (c.length === 2 && c.codePointAt(0)! > 0xffff),
      );
    }
    if (kept.length === 0) return kept;
    rest = kept.join("");
  }
  return kept;
}

/** At most `count` items, evenly spread and always including both ends. */
function spread<T>(items: readonly T[], count: number): readonly T[] {
  if (items.length <= count) return items;
  if (count <= 1) return items.slice(0, count);
  const step = (items.length - 1) / (count - 1);
  return Array.from({ length: count }, (_, i) => items[Math.round(i * step)]!);
}

/**
 * Repeats alphanumerics so that they make up most draws of a class that also
 * accepts punctuation: `.` should read like text, yet still cover the rest.
 */
function weigh(members: readonly string[]): readonly string[] {
  const readable = members.filter((c) => /[A-Za-z0-9]/.test(c));
  const others = members.length - readable.length;
  if (readable.length === 0 || others === 0) return members;
  const copies = Math.min(4, Math.ceil((5 * others) / readable.length));
  if (copies === 1) return members;
  const table = [...members];
  for (let i = 1; i < copies; i++) table.push(...readable);
  return table;
}

/** Any printable text. Built on first use. */
let loose: readonly string[] | undefined;

function makeClass(
  key: string,
  matchers: readonly Matcher[],
  found: readonly string[],
  complete: boolean,
): CharClass | null {
  if (found.length === 0) return null;
  const narrow = found.filter((c) => c.length === 1);
  const members = narrow.length > 0 ? narrow : found;
  return {
    key,
    matchers,
    members,
    table: weigh(members),
    width: members[0]!.length as 1 | 2,
    complete: complete && members.length === found.length,
  };
}

/**
 * Members of a conjunction. `hints` are characters worth trying besides ASCII:
 * a class that names `é` should produce some, a class that merely tolerates it
 * should not.
 */
function resolve(
  key: string,
  matchers: readonly Matcher[],
  hints: string,
  complete: boolean,
): CharClass | null {
  const ascii = filter(PRINTABLE, matchers);
  const wide =
    hints === ""
      ? []
      : [...new Set(filter(hints, matchers))].filter((c) => c > "~");
  if (ascii.length > 0) {
    const share = Math.max(4, Math.ceil(ascii.length / 3));
    const narrow = wide.filter((c) => c.length === 1);
    return makeClass(
      key,
      matchers,
      [...ascii, ...spread(narrow, share)],
      complete,
    );
  }
  if (wide.length > 0) {
    return makeClass(key, matchers, spread(wide, MAX_MEMBERS), false);
  }
  const unicode = matchers.every((m) => m.unicode);
  for (let i = 0; i < CHUNKS.length; i++) {
    if (CHUNKS[i]!.astral && !unicode) continue;
    const found = filter(chunkText(i), matchers);
    if (found.length > 0) {
      return makeClass(key, matchers, spread(found, MAX_MEMBERS), false);
    }
  }
  return null;
}

/** Resolved classes are shared by every plan; bounded, oldest out first. */
const RESOLVED = new Map<string, CharClass | null>();
const RESOLVED_LIMIT = 1024;

function cached(key: string, build: () => CharClass | null): CharClass | null {
  const known = RESOLVED.get(key);
  if (known !== undefined) return known;
  const built = build();
  if (RESOLVED.size >= RESOLVED_LIMIT) {
    RESOLVED.delete(RESOLVED.keys().next().value!);
  }
  RESOLVED.set(key, built);
  return built;
}

/** Flags that change which characters an atom accepts. */
const atomFlags = (flags: string): string => flags.replace(/[^isuv]/g, "");

function sourceMatcher(source: string, flags: string): Matcher {
  const kept = atomFlags(flags);
  return {
    key: `${kept}/${source}`,
    literal: null,
    source,
    flags: kept,
    unicode: /[uv]/.test(kept),
    scan: null,
  };
}

/** The class id of free text: no condition at all. */
export const ANY = 0;
/** The slot holding the second half of a two-unit character. */
export const TAIL = -1;
/** No character meets both classes. */
export const EMPTY = -2;

const DERIVED_LIMIT = 4096;

/**
 * The classes of one plan, numbered from 0 so that slots and intersections are
 * plain integer lookups while drawing.
 */
export class CharTable {
  readonly classes: CharClass[] = [];
  /** `tables[id]` is `classes[id].table`, one indirection less per draw. */
  readonly tables: Array<readonly string[]> = [];
  private readonly ids = new Map<string, number>();
  private meets: number[][] = [];
  /** What `\b` tells apart, and what separates words in free text. */
  boundary: { word: number; other: number; space: number } | null = null;
  private sealed = Number.POSITIVE_INFINITY;

  constructor() {
    this.add({
      key: "",
      matchers: [],
      members: ALNUM,
      table: ALNUM,
      width: 1,
      complete: false,
    });
  }

  private add(charClass: CharClass): number {
    const known = this.ids.get(charClass.key);
    if (known !== undefined) return known;
    const id = this.classes.length;
    this.classes.push(charClass);
    this.tables.push(charClass.table);
    this.ids.set(charClass.key, id);
    this.meets.push([]);
    return id;
  }

  /** A single character, or both of its cases under `i`. */
  literal(char: string, flags: string): number {
    const folded = [...new Set([char, char.toLowerCase(), char.toUpperCase()])];
    if (!flags.includes("i") || folded.length === 1) {
      const key = `=${char}`;
      return this.add({
        key,
        matchers: [
          {
            key,
            literal: char,
            source: "",
            flags: "",
            unicode: true,
            scan: null,
          },
        ],
        members: [char],
        table: [char],
        width: char.length as 1 | 2,
        complete: true,
      });
    }
    const code = char.codePointAt(0)!;
    const source = /[uv]/.test(flags)
      ? `\\u{${code.toString(16)}}`
      : `\\u${code.toString(16).padStart(4, "0")}`;
    const matcher = sourceMatcher(source, flags);
    const found = cached(matcher.key, () =>
      makeClass(
        matcher.key,
        [matcher],
        filter(folded.filter((c) => c.length === char.length).join(""), [
          matcher,
        ]),
        true,
      ),
    );
    return found ? this.add(found) : EMPTY;
  }

  /**
   * The characters matched by an atom's source text. `hints` are the
   * non-ASCII ones it names; `complete` tells that it accepts printable ASCII
   * only.
   */
  atom(source: string, flags: string, hints = "", complete = false): number {
    const matcher = sourceMatcher(source, flags);
    const key = `${matcher.key}\0${hints}`;
    const found = cached(key, () => resolve(key, [matcher], hints, complete));
    return found ? this.add(found) : EMPTY;
  }

  /** The two-unit characters among `hints` that an atom matches. */
  astral(source: string, flags: string, hints: string): number {
    const matcher = sourceMatcher(source, flags);
    const key = `${matcher.key}\0${hints}\0astral`;
    const found = cached(key, () => {
      const wide = filter(hints, [matcher]).filter((c) => c.length === 2);
      return makeClass(key, [matcher], spread(wide, MAX_MEMBERS), false);
    });
    return found ? this.add(found) : EMPTY;
  }

  /** Any one character that `source` (one or more atoms) does not match. */
  not(source: string, flags: string): number {
    return this.atom(`(?!${source})[^]`, flags);
  }

  accepts(id: number, char: string): boolean {
    return filter(char, this.classes[id]!.matchers).length > 0;
  }

  /** The id of the characters in both classes, or {@link EMPTY}. */
  meet(a: number, b: number): number {
    if (a === b || b === ANY) return a;
    if (a === ANY) return b;
    const known = this.meets[a]![b];
    return known !== undefined ? known : this.computeMeet(a, b);
  }

  private computeMeet(first: number, second: number): number {
    // Ordered by key, so that the result does not depend on which of the two
    // came first in the draw that happened to need it.
    const swap = this.classes[first]!.key > this.classes[second]!.key;
    const a = swap ? second : first;
    const b = swap ? first : second;
    const left = this.classes[a]!;
    const right = this.classes[b]!;
    const extra = right.matchers.filter(
      (m) => !left.matchers.some((known) => known.key === m.key),
    );
    let id: number;
    if (extra.length === 0) {
      id = a;
    } else if (extra.length + left.matchers.length === right.matchers.length) {
      id = b;
    } else {
      const matchers = [...left.matchers, ...extra];
      const key = `${left.key}\x01${right.key}`;
      const found = cached(key, () => {
        const whole = left.complete ? left : right.complete ? right : null;
        if (whole) {
          return makeClass(
            key,
            matchers,
            filter(whole.members.join(""), matchers),
            true,
          );
        }
        const hints = [...left.members, ...right.members].join("");
        return resolve(key, matchers, hints, false);
      });
      // Reusing an unchanged complete operand lets repeated intersections
      // settle on a handful of ids.
      if (!found) id = EMPTY;
      else if (left.complete && found.members.length === left.members.length)
        id = a;
      else if (right.complete && found.members.length === right.members.length)
        id = b;
      else id = this.add(found);
    }
    this.meets[a]![b] = id;
    this.meets[b]![a] = id;
    return id;
  }

  useBoundaries(): void {
    this.boundary ??= {
      word: this.atom("\\w", "", "", true),
      other: this.atom("\\W", ""),
      space: this.literal(" ", ""),
    };
  }

  /** Lets free text hold punctuation too. */
  loosen(): void {
    this.tables[ANY] = loose ??= weigh([...PRINTABLE]);
  }

  /** Marks the current classes as the pattern's own; later ones are derived. */
  seal(): void {
    this.sealed = this.classes.length;
  }

  /** Forgets derived classes once they outgrow their bound. Between draws. */
  trim(): void {
    if (this.classes.length <= this.sealed + DERIVED_LIMIT) return;
    for (const charClass of this.classes.slice(this.sealed)) {
      this.ids.delete(charClass.key);
    }
    this.classes.length = this.sealed;
    this.tables.length = this.sealed;
    this.meets = this.classes.map(() => []);
  }
}
