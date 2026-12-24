/** Strings: what the pipe asks for, and the ways to draw it. */
import {
  type Bounds,
  contradiction,
  type Draw,
  drawFrom,
  impossible,
  type Leaf,
  type LeafDefaults,
  type LeafSchema,
  listed,
  oneOf,
  type Pipe,
  planInput,
  readBounds,
  roleOf,
  type Tier,
  typeOf,
  type Way,
} from "./leaf-pipe.ts";
import {
  checksummed,
  chronological,
  emoji,
  FORMATS,
  inYearsOf,
  isChecksummed,
  isChronological,
  type Parts,
  readOrder,
} from "./leaf-formats.ts";
import { planString } from "./pattern-string.ts";
import {
  ALPHANUMERICS,
  characters,
  intBetween,
  pickOne,
  type Random,
} from "./random.ts";
import type { PipeItem } from "./schema.ts";
import type { SemanticKind } from "./semantic-ranges.ts";

/** Compiles the schema a string is converted into, given what follows it. */
export type CompileTarget = (
  schema: LeafSchema,
  items: readonly PipeItem[],
) => Leaf;

interface Shape {
  /** In UTF-16 units; `soft` caps free growth. */
  min: number;
  max: number;
  soft: number;
  /** Lengths ruled out one by one. */
  not: readonly number[];
  bytes: Bounds;
  graphemes: Bounds;
  words: Bounds;
  startsWith: string;
  endsWith: string;
  includes: string[];
  excludes: string[];
  patterns: RegExp[];
  /** Types of the formats asked for, in order. */
  formats: string[];
  /** The characters free text is made of. */
  alphabet: string;
}

/** What plain text of an allowed length, prefix and alphabet guarantees. */
const PLAIN = new Set(
  (
    "string any unknown length min_length max_length not_length non_empty " +
    "empty bytes min_bytes max_bytes graphemes min_graphemes max_graphemes " +
    "starts_with ends_with includes trim trim_start trim_end normalize " +
    "to_lower_case to_upper_case to_boolean to_string stringify_json"
  ).split(" "),
);

/** Constraints a value found from the name of the field can be tried against. */
const LENGTHS = new Set(
  (
    "string any unknown length min_length max_length not_length non_empty " +
    "bytes min_bytes max_bytes not_bytes graphemes min_graphemes " +
    "max_graphemes not_graphemes trim trim_start trim_end normalize " +
    "to_lower_case to_upper_case"
  ).split(" "),
);

/** Draws of realistic values before making one up. */
const REALISTIC_ATTEMPTS = 20;
/** Draws of a string no pattern describes, which cost next to nothing. */
const ATTEMPTS = 400;

export function stringLeaf(
  pipe: Pipe,
  defaults: LeafDefaults,
  compileTarget: CompileTarget,
): Leaf<string> {
  const values = listed(pipe.input);
  if (values) {
    return oneOf(
      values.filter((value) => typeof value === "string"),
      pipe,
    );
  }
  const leaf = planInput(pipe, (items, certain) =>
    planText(items, certain, pipe, defaults, compileTarget),
  );
  return { ...leaf, kind: kindOf(pipe), accepts: pipe.accepts };
}

/** What a string has to be, for a value found from the name of the field. */
function kindOf(pipe: Pipe): SemanticKind {
  const formats = pipe.input.filter(
    (item) =>
      item.requirement instanceof RegExp ||
      (item.kind === "validation" &&
        roleOf(item) === "constraint" &&
        !LENGTHS.has(item.type) &&
        !ORDERS.has(item.type)),
  );
  if (formats.length === 1 && NAMED.has(formats[0]!.type)) {
    return formats[0]!.type as SemanticKind;
  }
  const isFree =
    formats.length === 0 &&
    pipe.within(LENGTHS) &&
    (pipe.change === undefined || !targetOf(pipe));
  return isFree ? "string" : "constrained";
}

const ORDERS = new Set(["min_value", "max_value", "gt_value", "lt_value"]);

/** Formats of which a name can tell more. */
const NAMED = new Set<string>([
  "url",
  "iso_date",
  "iso_date_time",
  "iso_date_time_second",
  "iso_timestamp",
] satisfies SemanticKind[]);

function readShape(items: readonly PipeItem[], soft: number): Shape | string {
  const { min, max, not } = readBounds(items, ["length"]);
  const shape: Shape = {
    min,
    max,
    soft,
    not,
    bytes: readBounds(items, ["bytes"]),
    graphemes: readBounds(items, ["graphemes"]),
    words: readBounds(items, ["words"]),
    startsWith: "",
    endsWith: "",
    includes: [],
    excludes: [],
    patterns: [],
    formats: [],
    alphabet: ALPHANUMERICS,
  };
  let { alphabet } = shape;
  const literals: [type: string, text: string][] = [];
  for (const { kind, type, requirement } of items) {
    if (kind === "transformation") {
      if (type === "to_upper_case") alphabet = keep(alphabet, /[A-Z\d]/);
      else if (/^to_\w+_case$/.test(type)) {
        alphabet = keep(alphabet, /[a-z\d]/);
      }
      continue;
    }
    if (kind !== "validation") continue;
    if (type !== "regex") shape.formats.push(type);
    if (requirement instanceof RegExp) {
      const plain = literalOf(requirement);
      if (plain) literals.push(...plain);
      else shape.patterns.push(requirement);
    } else if (typeof requirement === "string") {
      literals.push([type, requirement]);
    }
  }
  for (const [type, requirement] of literals) {
    if (type === "starts_with") {
      const [short, long] = byLength(shape.startsWith, requirement);
      if (!long.startsWith(short)) {
        return `it cannot start with both ${quote(short)} and ${quote(long)}`;
      }
      shape.startsWith = long;
    } else if (type === "ends_with") {
      const [short, long] = byLength(shape.endsWith, requirement);
      if (!long.endsWith(short)) {
        return `it cannot end with both ${quote(short)} and ${quote(long)}`;
      }
      shape.endsWith = long;
    } else if (type === "includes") {
      shape.includes.push(requirement);
    } else if (type === "excludes") {
      if (requirement === "") return "every string includes the empty one";
      shape.excludes.push(requirement);
      // Without one of its characters no free text holds the excluded one.
      alphabet = alphabet.replaceAll(rarest(requirement), "");
    }
  }
  shape.alphabet = alphabet;
  shape.includes = shape.includes.filter(
    (text) =>
      !shape.startsWith.includes(text) && !shape.endsWith.includes(text),
  );
  return (
    contradiction(shape, "length") ??
    contradiction(shape.bytes, "byte count") ??
    contradiction(shape.graphemes, "grapheme count") ??
    contradiction(shape.words, "word count") ??
    shape
  );
}

/**
 * What a regex without any operator asks for, as `/@example\.com$/` does: an
 * end is much easier to provide than a pattern to merge.
 */
function literalOf({ source, flags }: RegExp): [string, string][] | null {
  const parts = /^(\^?)((?:[^\\^$.*+?()[\]{}|]|\\[^\w\s])+)(\$?)$/.exec(source);
  if (!parts || /[imy]/.test(flags)) return null;
  const text = parts[2]!.replace(/\\(.)/g, "$1");
  if (parts[1] && parts[3]) return null;
  if (parts[1]) return [["starts_with", text]];
  return [[parts[3] ? "ends_with" : "includes", text]];
}

const quote = (text: string) => JSON.stringify(text);

const byLength = (a: string, b: string): [short: string, long: string] =>
  a.length < b.length ? [a, b] : [b, a];

const keep = (alphabet: string, characters: RegExp) =>
  [...alphabet].filter((character) => characters.test(character)).join("");

/** The character of `text` whose loss costs free text the least. */
const rarest = (text: string) =>
  [...text].find((character) => !ALPHANUMERICS.includes(character)) ?? text[0]!;

function planText(
  items: readonly PipeItem[],
  certain: boolean,
  pipe: Pipe,
  defaults: LeafDefaults,
  compileTarget: CompileTarget,
): Leaf<string> {
  const shape = readShape(items, defaults.defaultStringMaxLength);
  if (typeof shape === "string") return impossible(shape);
  const target = pipe.change
    ? targetWays(pipe, shape, compileTarget)
    : { ways: [], only: false };
  if (target === null) {
    return impossible("what it is converted into has no value");
  }
  const own = target.only ? [] : ownWays(items, shape, certain, pipe);
  const regex = items.find(({ requirement }) => requirement instanceof RegExp);
  const pattern = regex && String(regex.requirement);
  return drawFrom(
    [...target.ways, ...own],
    pipe,
    pattern === undefined
      ? Math.max(ATTEMPTS, defaults.maxRegexAttempts)
      : defaults.maxRegexAttempts,
    pattern === undefined ? "string" : `string matching ${pattern}`,
    pattern,
  );
}

/** The way a draw stands for, or the reason why there is none. */
const way =
  <T>(draw: Draw<T> | string, more: Omit<Tier<T>, "draw"> = {}): Way<T> =>
  () =>
    typeof draw === "string" ? draw : { draw, ...more };

/** The ways to draw a string from what its own pipe says of it. */
function ownWays(
  items: readonly PipeItem[],
  shape: Shape,
  certain: boolean,
  pipe: Pipe,
): Way<string>[] {
  const { formats, patterns, startsWith } = shape;
  const checksum = formats.find(isChecksummed);
  if (checksum) return checksummed(checksum, shape, pipe.accepts);

  const ways: Way<string>[] = [];
  const time = formats.find(isChronological);
  const named = formats.find((type) => Object.hasOwn(FORMATS, type));
  if (time) {
    const covered = new Set([
      ...["string", "any", "unknown", "starts_with", time],
      ...["min_value", "max_value", "gt_value", "lt_value"],
    ]);
    const covers = certain && pipe.within(covered);
    const order = readOrder(items, startsWith);
    for (const layout of chronological(
      time,
      order,
      covers ? null : pipe.accepts,
    )) {
      ways.push(() => {
        const tier = layout();
        return typeof tier === "string" ? tier : { ...tier, certain: covers };
      });
    }
    // The pattern alone would draw any year.
    if (order === null) {
      ways.push(() =>
        way(patterned({ ...shape, startsWith: "202" }, patterns))(),
      );
    }
    ways.push(() => {
      const like = patterned(shape, patterns);
      return typeof like === "string" ? like : { draw: inYearsOf(time, like) };
    });
  } else if (formats.includes("emoji")) {
    const draw = emoji({ ...shape, length: shape });
    ways.push(way(draw ?? "no sequence of emoji has the size asked for"));
  } else if (named) {
    ways.push(...formatWays(named, items, shape, certain, pipe));
  }
  if (!time && isBounded(shape.words))
    ways.push(...wordWays(shape, pipe.accepts));
  if (patterns.length > 0) {
    ways.push(...patternWays(shape, certain, pipe));
  } else if (!named) {
    ways.push(...freeWays(shape, certain, pipe));
  }
  // Failing that, the bounds of `minValue()` and others, named by the pipe.
  const edges = items
    .filter(({ type }) => /_value$/.test(type))
    .map(({ requirement }) => requirement)
    .filter((edge) => typeof edge === "string")
    .filter(pipe.accepts);
  if (edges.length > 0) ways.push(way((random) => pickOne(random, edges)));
  return ways;
}

const isBounded = ({ min, max, not }: Bounds) =>
  min > 0 || max < Infinity || not.length > 0;

/** Shortest value of a format to make up while the maximum leaves a choice. */
const MADE_UP = 12;
const CHOICE = 4;

function formatWays(
  named: string,
  items: readonly PipeItem[],
  shape: Shape,
  certain: boolean,
  pipe: Pipe,
): Way<string>[] {
  const { realistic, samples, fit, patterns = [], ...format } = FORMATS[named]!;
  const own = items.find(({ type }) => type === named)!.requirement;
  // The format's own pattern is implied by the narrower ones below.
  const others = shape.patterns.filter((regex) => regex !== own);
  const ways: Way<string>[] = [];
  /** Draws faker values where the ones like them are accepted. */
  const addRealistic = (draw: Draw<string>, like: readonly string[]) => {
    const accepted = like.filter(pipe.accepts).length;
    if (accepted === 0) return;
    ways.push(
      way(draw, {
        live: true,
        attempts: REALISTIC_ATTEMPTS,
        sufficient: accepted === like.length,
        certain:
          certain &&
          format.certain === true &&
          pipe.within(new Set(["string", "any", "unknown", named])),
      }),
    );
  };
  addRealistic(realistic, samples);

  const parts: Parts = { ...shape, middle: shape.includes.join("") };
  if (fit && fixedLength(shape) > 0) {
    addRealistic(
      (random, faker, path) =>
        fit(realistic(random, faker, path)!, parts, faker.lorem.word()),
      samples.map((sample) => fit(sample, parts, "sample")),
    );
  }
  if (others.length > 0) {
    addRealistic(
      (random, faker, path) => realistic(random, faker, path)!.toLowerCase(),
      samples.map((sample) => sample.toLowerCase()),
    );
    // Such a pattern often describes the whole text, or all but its start.
    const alone = patterned(shape, others);
    ways.push(way(alone));
    if (typeof alone !== "string") {
      ways.push(
        way((random, faker, path) => {
          const text = alone(random, faker, path);
          return (
            text && noise(random, intBetween(random, 3, 8), LETTERS) + text
          );
        }),
      );
    }
  }
  // Left to themselves, patterns give texts of any length, `u@l.io` included.
  const min = Math.max(shape.min, Math.min(MADE_UP, shape.max - CHOICE));
  for (const narrow of patterns) {
    ways.push(() => way(patterned({ ...shape, min }, [narrow, ...others]))());
  }
  if (shape.patterns.length === 0) {
    for (const narrow of patterns) {
      ways.push(() => way(patterned(shape, [narrow]))());
    }
  }
  return ways;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/** The shape with bytes and graphemes read as the lengths they allow. */
function loosened(shape: Shape): Shape {
  const { bytes, graphemes } = shape;
  return {
    ...shape,
    min: Math.max(shape.min, Math.ceil(bytes.min / 3), graphemes.min),
    max: Math.min(shape.max, bytes.max),
    soft: Math.min(shape.soft, 2 * graphemes.max),
    bytes: UNBOUNDED,
    graphemes: UNBOUNDED,
  };
}

const isSized = ({ bytes, graphemes }: Shape) =>
  isBounded(bytes) || isBounded(graphemes);

function patternWays(
  shape: Shape,
  certain: boolean,
  pipe: Pipe,
): Way<string>[] {
  const { patterns } = shape;
  const covered = certain && pipe.within(MATCHED);
  const ways: Way<string>[] = [
    () => way(patterned(shape, patterns), { certain: covered, misses: true })(),
  ];
  // Bytes and graphemes were read as characters, of which there may be fewer.
  if (isSized(shape)) {
    ways.push(() => way(patterned(loosened(shape), patterns))());
  }
  return ways;
}

/** Text nothing describes but its size, its ends and what it includes. */
function freeWays(shape: Shape, certain: boolean, pipe: Pipe): Way<string>[] {
  const fixed = fixedParts(shape);
  const folded = pipe.strict.length < pipe.input.length;
  const lasting = folded
    ? /^[a-z\d]*$/.test(fixed) &&
      (fixed === "" || !/[A-Z]/.test(shape.alphabet))
    : /^[ -~]*$/.test(fixed);
  const ways: Way<string>[] = [
    way(plain(shape), {
      // One byte a character, and nothing a fold would change.
      certain: certain && lasting && pipe.within(PLAIN),
    }),
  ];
  if (isSized(shape)) ways.push(way(wide(shape)));
  // The parts may only fit by overlapping, which is a matter of matching.
  if (fixed !== "") {
    ways.push(() => way(patterned(loosened(shape), []))());
  }
  return ways;
}

/** What `planString` checks on every string it returns. */
const MATCHED = new Set(
  (
    "string any unknown regex length min_length max_length non_empty empty " +
    "starts_with ends_with includes base64 bic cuid2 decimal digits domain " +
    "email emoji hash hex_color hexadecimal ip ipv4 ipv6 isrc jws_compact mac " +
    "mac48 mac64 nanoid octal rfc_email slug ulid uuid to_string to_boolean"
  ).split(" "),
);

const UNBOUNDED: Bounds = { min: 0, max: Infinity, not: [] };

/** Lengths in characters, each being one byte and one grapheme. */
function characterBounds(shape: Shape): { min: number; max: number } {
  const { bytes, graphemes } = shape;
  return {
    min: Math.max(shape.min, bytes.min, graphemes.min),
    max: Math.min(shape.max, bytes.max, graphemes.max),
  };
}

/** Free characters that long fixed parts still leave under the usual cap. */
const ROOM = 8;

const fixedParts = ({ startsWith, includes, endsWith }: Shape) =>
  startsWith + includes.join("") + endsWith;

const fixedLength = (shape: Shape) => fixedParts(shape).length;

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** Text matching patterns, or the reason why there is none. */
function patterned(
  shape: Shape,
  patterns: readonly RegExp[],
): Draw<string> | string {
  const { min, max } = characterBounds(shape);
  // Fixed parts are patterns like the others, read as those are.
  const flags = patterns.some((regex) => /[uv]/.test(regex.flags)) ? "u" : "";
  const fixed = [
    ...shape.excludes.map((text) => `^(?![\\s\\S]*${escaped(text)})`),
    ...(shape.startsWith ? [`^${escaped(shape.startsWith)}`] : []),
    ...(shape.endsWith ? [`${escaped(shape.endsWith)}$`] : []),
    ...shape.includes.map(escaped),
  ].map((source) => new RegExp(source, flags));
  const result = planString({
    patterns: [...patterns, ...fixed],
    minLength: min,
    maxLength: max === Infinity ? undefined : max,
    softMaxLength: Math.max(shape.soft, fixedLength(shape) + ROOM),
  });
  if ("infeasible" in result) return result.infeasible;
  const { plan } = result;
  if (shape.alphabet.length === ALPHANUMERICS.length) {
    return (random) => plan.draw(random);
  }
  // Patterns do not know what a later `toLowerCase()` will make of the text.
  const lower = !/[A-Z]/.test(shape.alphabet);
  const upper = !/[a-z]/.test(shape.alphabet);
  return (random) => {
    const text = plan.draw(random);
    if (text === null) return null;
    return lower ? text.toLowerCase() : upper ? text.toUpperCase() : text;
  };
}

/** Longer texts repeat a chunk: nobody reads that much noise. */
const CHUNK = 1024;
const LONGEST = 1 << 28;

function noise(random: Random, length: number, alphabet: string): string {
  return length <= 4 * CHUNK
    ? characters(random, length, alphabet)
    : characters(random, CHUNK, alphabet)
        .repeat(Math.ceil(length / CHUNK))
        .slice(0, length);
}

interface Room {
  length: Bounds;
  bytes: Bounds;
  graphemes: Bounds;
}

/** What the fixed parts leave of the length, the bytes and the graphemes. */
function roomIn(shape: Shape): Room {
  const fixed = fixedParts(shape);
  const { length } = fixed;
  let [bytes, graphemes] = [length, length];
  if (!/^[ -~]*$/.test(fixed) && isSized(shape)) {
    bytes = new TextEncoder().encode(fixed).length;
    graphemes = [...new Intl.Segmenter().segment(fixed)].length;
  }
  const without = ({ min, max, not }: Bounds, taken: number): Bounds => ({
    min: Math.max(0, min - taken),
    max: max - taken,
    not,
  });
  return {
    length: without(shape, length),
    bytes: without(shape.bytes, bytes),
    graphemes: without(shape.graphemes, graphemes),
  };
}

const NO_ROOM = "no text has the length, the bytes and the graphemes asked for";

/** Free text between the fixed parts, or the reason why there is none. */
function plain(shape: Shape): Draw<string> | string {
  const { startsWith, endsWith, includes, alphabet, soft, not } = shape;
  const { length: units, bytes, graphemes } = roomIn(shape);
  const low = Math.max(units.min, bytes.min, graphemes.min);
  const most = Math.min(units.max, bytes.max, graphemes.max);
  if (low > most) return NO_ROOM;
  if (low > LONGEST) return `strings of ${low} characters are not supported`;
  const middle = includes.join("");
  const fixed = fixedLength(shape);
  const room = Math.max(soft - fixed, Math.min(soft, fixed === 0 ? 0 : ROOM));
  const high = Math.min(most, Math.max(low, room));
  if (alphabet === "" && low > 0) return "every character is excluded";
  let length = (random: Random) => intBetween(random, low, high);
  if (alphabet === "") length = () => 0;
  else if (not.length > 0) {
    const lengths = Array.from({ length: high - low + 1 }, (_, i) => low + i);
    const allowed = lengths.filter((free) => !not.includes(free + fixed));
    // Ruled out up to the cap: the next one allowed is as short as it gets.
    let next = high + 1;
    while (allowed.length === 0) {
      if (next > most) return "every length is excluded";
      if (!not.includes(next + fixed)) allowed.push(next);
      next++;
    }
    length = (random) => pickOne(random, allowed);
  }
  if (fixed === 0) return (random) => noise(random, length(random), alphabet);
  return (random) => {
    const free = length(random);
    const before = middle === "" ? free : intBetween(random, 0, free);
    return (
      startsWith +
      noise(random, before, alphabet) +
      middle +
      noise(random, free - before, alphabet) +
      endsWith
    );
  };
}

/** Characters by the bytes they take, all of one UTF-16 unit. */
const BASES = [
  [...LETTERS],
  [..."éèàùçñöüßøåœ"],
  [..."あいうえおかきくけこさしすせそ"],
];
/** Marks that belong to the character before them, of two and three bytes. */
const MARKS = [
  [..."\u0301\u0300\u0302\u0308"],
  [..."\u20d0\u20d1\u20d6\u20d7"],
];

/**
 * Text of more bytes than characters, or of fewer graphemes: letters of one to
 * three bytes, and marks on the first one, which add none to its grapheme.
 */
function wide(shape: Shape): Draw<string> | string {
  const { startsWith, endsWith, includes } = shape;
  const { length, bytes, graphemes } = roomIn(shape);
  const units = Math.max(length.min, graphemes.min, Math.ceil(bytes.min / 3));
  const letters = Math.min(units, graphemes.max);
  const marks = units - letters;
  const size = Math.max(bytes.min, letters + 2 * marks);
  if (
    units > length.max ||
    size > Math.min(bytes.max, 3 * units) ||
    (letters < 1 && marks > 0)
  ) {
    return NO_ROOM;
  }
  if (units > LONGEST) {
    return `strings of ${units} characters are not supported`;
  }
  return (random) => {
    let spare = size - letters - 2 * marks;
    const take = (most: number) => {
      const taken = Math.min(most, spare);
      spare -= taken;
      return taken;
    };
    const text = Array.from({ length: letters }, () =>
      pickOne(random, BASES[take(2)]!),
    );
    for (let i = 0; i < marks; i++) {
      text[0] += pickOne(random, MARKS[take(1)]!);
    }
    return startsWith + includes.join("") + text.join("") + endsWith;
  };
}

/** Sentences of a given number of words, around whatever else is asked for. */
function wordWays(shape: Shape, accepts: Pipe["accepts"]): Way<string>[] {
  const { words, patterns } = shape;
  const { min, max } = words;
  const least = Math.max(1, min);
  const most = Math.max(least, Math.min(max, min + 4));
  const ways: Way<string>[] = [];
  if (max > 0) {
    if (patterns.length === 0) {
      const { startsWith, endsWith } = shape;
      // `Hello` and `foo` are words of their own, `(` and `!` are not.
      const start = startsWith + (/[a-z\d]$/i.test(startsWith) ? " " : "");
      const middle = shape.includes.map((text) => ` ${text}`).join("");
      const end = (/^[a-z\d]/i.test(endsWith) ? " " : "") + endsWith;
      const taken = (start + middle + end).match(/[a-z\d]\S*/gi)?.length ?? 0;
      const sentence = (count: number, word: () => string) =>
        start +
        Array.from({ length: Math.max(1, count - taken) }, word).join(" ") +
        middle +
        end;
      // Words too long or too few for the rest of the pipe are made up.
      if (accepts(sentence(least, () => "tempora"))) {
        ways.push(
          way(
            (random, faker) =>
              sentence(intBetween(random, least, most), () =>
                faker.lorem.word(),
              ),
            { attempts: REALISTIC_ATTEMPTS, live: true, sufficient: true },
          ),
        );
      }
    }
    for (const character of ["[A-Za-z]", "\\S"]) {
      const spaced = `^(?:${character}+ ){${least - 1},${most - 1}}${character}+$`;
      ways.push(() =>
        way(patterned(shape, [...patterns, new RegExp(spaced)]))(),
      );
    }
  }
  if (min === 0) ways.push(way(() => ""));
  return ways;
}

/** Types written as text that a conversion reads back. */
const TARGETS: Readonly<Record<string, string>> = {
  to_number: "number",
  to_bigint: "bigint",
  to_date: "date",
  parse_json: "json",
  parse_boolean: "boolean",
};

/**
 * What the text is turned into, as far as it can be told. After a function
 * nobody can read, a schema of another type still tells what it returns:
 * `pipe(string(), transform((s) => new Date(s)), date())`.
 */
function targetOf(pipe: Pipe): { type: string; guessed: boolean } | null {
  const type = TARGETS[typeOf(pipe.change!)];
  if (type) return { type, guessed: false };
  if (!["transform", "raw_transform"].includes(pipe.change!.type)) return null;
  const next = pipe.rest.find(({ kind }) => kind !== "metadata");
  if (next?.kind !== "schema") return null;
  return ["number", "bigint", "date"].includes(next.type)
    ? { type: next.type, guessed: true }
    : null;
}

/** How to write each type so that it is read back, the usual way first. */
const WRITERS: Readonly<Record<string, readonly ((v: never) => string)[]>> = {
  number: [(value: number) => String(value)],
  bigint: [(value: bigint) => String(value)],
  date: [
    (value: Date) => value.toISOString(),
    (value: Date) => value.toISOString().slice(0, 10),
    (value: Date) => value.toISOString().slice(0, 16),
    (value: Date) => value.toISOString().slice(0, 19),
  ],
};

interface TargetWays {
  ways: Way<string>[];
  /** The string's own ways have nothing to add. */
  only: boolean;
}

/**
 * Ways to draw texts a conversion turns into a value the rest of the pipe
 * wants. Null when there is no such value.
 */
function targetWays(
  pipe: Pipe,
  shape: Shape,
  compileTarget: CompileTarget,
): TargetWays | null {
  const change = pipe.change!;
  const target = targetOf(pipe);
  if (!target) {
    const none = typeOf(change) === "to_boolean" && pipe.accepts("");
    // Only the empty string converts to false, and it is rarely drawn.
    return {
      ways: none && !pipe.accepts("a") ? [way(() => "")] : [],
      only: false,
    };
  }
  const { type, guessed } = target;
  if (type === "json") return jsonWays(pipe, compileTarget);
  if (type === "boolean") {
    const words = booleanWords(change).filter(pipe.accepts);
    if (words.length === 0) return null;
    return { ways: [way((random) => pickOne(random, words))], only: true };
  }

  const rest =
    // `transform(parseInt)` drops what an integer does not have.
    change["operation"] === Number.parseInt
      ? [INTEGER, ...pipe.rest]
      : pipe.rest;
  const ways = numericWays(type, rest, shape, compileTarget);
  if (ways.length === 0) return guessed ? { ways: [], only: false } : null;
  if (!guessed) return { ways, only: false };
  // A guess is wrong at times: the usual text is then drawn as well.
  const guess = drawFrom(ways, pipe, REHEARSED, type);
  if (guess.doubtful) return { ways: [], only: false };
  const draw: Draw<string> = (random, faker, path) =>
    random() < 0.75 ? guess.draw(random, faker, path) : null;
  return { ways: [way(draw, { live: true, attempts: 1 })], only: false };
}

const INTEGER: PipeItem = { kind: "validation", type: "integer" };

/**
 * Ways to write a number, a bigint or a date that `items` accept, tried with
 * ever more of what a text such as `digits()` may ask for.
 */
function numericWays(
  type: string,
  items: readonly PipeItem[],
  shape: Shape,
  compileTarget: CompileTarget,
): Way<string>[] {
  const natural: PipeItem[] = [
    { kind: "validation", type: "min_value", requirement: 0 },
  ];
  if (type === "number") natural.push(INTEGER);
  if (shape.max < 16) {
    const most = 10 ** shape.max - 1;
    natural.push({ kind: "validation", type: "max_value", requirement: most });
  }
  const extras: PipeItem[][] = [[]];
  if (type === "number") extras.push([INTEGER]);
  if (type !== "date") extras.push(natural);
  return extras.flatMap((extra) => {
    const leaf = compileTarget({ type }, [...extra, ...items]);
    if (leaf.impossible !== undefined) return [];
    const pad = extra === natural ? shape.min : 0;
    return WRITERS[type]!.map((write) =>
      way<string>((random, faker, path) => {
        const value = leaf.draw(random, faker, path);
        return write(value as never).padStart(pad, "0");
      }),
    );
  });
}

/** Draws of a text that did well in rehearsal. */
const REHEARSED = 50;

/** The texts `parseBoolean()` reads, as its configuration writes them. */
function booleanWords(item: PipeItem): string[] {
  const config = item["config"] as
    | { truthy?: unknown[]; falsy?: unknown[] }
    | undefined;
  return [
    ...(config?.truthy ?? ["true", "1", "yes", "y", "on", "enabled"]),
    ...(config?.falsy ?? ["false", "0", "no", "n", "off", "disabled"]),
  ].filter((word) => typeof word === "string");
}

function jsonWays(pipe: Pipe, compileTarget: CompileTarget): TargetWays | null {
  const at = pipe.rest.findIndex(({ kind }) => kind === "schema");
  if (at < 0) {
    return {
      ways: [
        way((random) =>
          JSON.stringify({
            [noise(random, 6, LETTERS)]: intBetween(random, 0, 1000),
          }),
        ),
        way((random) => String(intBetween(random, 0, 9))),
      ],
      only: false,
    };
  }
  const leaf = compileTarget(
    pipe.rest[at] as unknown as LeafSchema,
    pipe.rest.slice(at + 1),
  );
  if (leaf.impossible !== undefined) return null;
  const draw: Draw<string> = (random, faker, path) =>
    JSON.stringify(leaf.draw(random, faker, path)) ?? null;
  return { ways: [way(draw, { live: true })], only: true };
}
