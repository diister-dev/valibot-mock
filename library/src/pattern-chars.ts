/**
 * Character classes, decided by the JavaScript engine itself: a class is the
 * source text of one regex atom, and its members are whatever that text
 * matches. Escapes, negations, properties, set operations and case folding are
 * therefore never re-implemented here.
 */
import { ALPHANUMERICS } from "./random.ts";

export class CharClass {
  /** Characters to draw from, the readable ones repeated. */
  readonly table: readonly string[];
  /** What else can be tried where none of `table` will do. */
  readonly spare: readonly string[];
  /** UTF-16 units taken by every character of the class. */
  readonly width: number;
  private readonly known = new Map<string, boolean>();
  private readonly pattern: RegExp | null;
  private wide: boolean | undefined;
  private usual: boolean | undefined;

  /** Without a `pattern`, the class is the characters of its table. */
  constructor(
    table: readonly string[],
    pattern: RegExp | null,
    spare: readonly string[] = [],
  ) {
    this.table = table;
    this.pattern = pattern;
    this.spare = spare;
    this.width = table[0]!.length;
  }

  accepts(char: string): boolean {
    let accepted = this.known.get(char);
    if (accepted === undefined) {
      accepted = this.pattern?.test(char) ?? this.table.includes(char);
      this.known.set(char, accepted);
    }
    return accepted;
  }

  /** Whether it accepts any character of a line. */
  get isWide(): boolean {
    this.wide ??= [...PRINTABLE, "é"].every((char) => this.accepts(char));
    return this.wide;
  }

  /** Whether it gives nothing but usual characters. */
  get isUsual(): boolean {
    this.usual ??= [...this.table, ...this.spare].every((char) =>
      PRINTABLE.includes(char),
    );
    return this.usual;
  }
}

const range = (lo: number, hi: number): string => {
  let text = "";
  for (let code = lo; code <= hi; code++) text += String.fromCodePoint(code);
  return text;
};

const PRINTABLE = range(0x20, 0x7e);

/** Free text: anything goes, but it reads best without punctuation. */
export const ANY = new CharClass([...ALPHANUMERICS], /[\s\S]/, [...PRINTABLE]);

const visible = (lo: number, hi: number): string =>
  (range(lo, hi).match(/[\p{L}\p{N}\p{P}\p{S}]/gu) ?? []).join("");

/**
 * Where to look for the members of a class that accepts no printable ASCII,
 * most readable first. Built on first use: most runs never need them.
 */
const CHUNKS: ReadonlyArray<() => string> = [
  () => "\n\r\t",
  () => visible(0xa1, 0x17f),
  () => visible(0x1f300, 0x1faff),
  () => visible(0x180, 0xd7ff),
  () => range(0, 0x1f) + range(0x7f, 0xd7ff) + range(0xe000, 0xffff),
  // Low surrogates first, so that no pair forms within the text.
  () => range(0xdc00, 0xdfff) + range(0xd800, 0xdbff),
  () => range(0x10000, 0x323af) + range(0xe0000, 0xe01ef),
];
const chunks: string[] = [];

const MAX_MEMBERS = 128;

/** At most `count` items, evenly spread and always including both ends. */
function spread(items: readonly string[], count: number): readonly string[] {
  if (items.length <= count) return items;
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
  return [
    ...members,
    ...Array(copies - 1)
      .fill(readable)
      .flat(),
  ];
}

/** Classes are shared by every plan; bounded, oldest out first. */
const CLASSES = new Map<string, readonly CharClass[]>();
const CLASSES_LIMIT = 1024;

/**
 * The class matched by the source text of an atom: none when it is empty, two
 * when its characters take one or two UTF-16 units. `hints` are characters
 * worth trying besides ASCII: a class that names `é` should produce some, a
 * class that merely tolerates it should not.
 */
export function classesOf(
  source: string,
  flags: string,
  hints: string,
): readonly CharClass[] {
  const kept = flags.replace(/[^isuv]/g, "");
  const key = `${kept}/${source}/${hints}`;
  let classes = CLASSES.get(key);
  if (classes === undefined) {
    classes = resolve(source, kept, hints);
    if (CLASSES.size >= CLASSES_LIMIT) {
      CLASSES.delete(CLASSES.keys().next().value!);
    }
    CLASSES.set(key, classes);
  }
  return classes;
}

function resolve(source: string, flags: string, hints: string): CharClass[] {
  const scan = new RegExp(source, `g${flags}`);
  const matched = (text: string) => [...new Set(text.match(scan))];
  const ascii = matched(PRINTABLE);
  const named = matched(hints).filter((c) => c > "~");
  const share = ascii.length === 0 ? MAX_MEMBERS : 4 + ascii.length / 3;
  let members = [...ascii, ...spread(named, Math.floor(share))];
  for (let i = 0; members.length === 0 && i < CHUNKS.length; i++) {
    chunks[i] ??= CHUNKS[i]!();
    members = [...spread(matched(chunks[i]!), MAX_MEMBERS)];
  }
  const whole = `^(?:${source})$`;
  const pattern = new RegExp(whole, flags);
  // `/^[a-f]+$/i` reads best in the case it is written in.
  const written = new RegExp(whole, flags.replace("i", ""));
  return [1, 2]
    .map((width) => members.filter((char) => char.length === width))
    .filter((chars) => chars.length > 0)
    .map((chars) => {
      const usual = chars.filter((char) => written.test(char));
      if (usual.length === 0) return new CharClass(weigh(chars), pattern);
      const others = chars.filter((char) => !usual.includes(char));
      return new CharClass(weigh(usual), pattern, others);
    });
}

const literals = new Map<string, CharClass>();

/** The class of a single character. */
export function literalOf(char: string): CharClass {
  let literal = literals.get(char);
  if (literal === undefined) {
    literal = new CharClass([char], null);
    literals.set(char, literal);
  }
  return literal;
}
