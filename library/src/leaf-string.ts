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
  type PipeItem,
  planInput,
  readBounds,
  type Tier,
  typeOf,
  type Way,
} from "./leaf-pipe.ts";
import {
  checksummed,
  chronological,
  emoji,
  FORMATS,
  isChecksummed,
  isChronological,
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
  capitalized: boolean;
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

const REALISTIC_ATTEMPTS = 3;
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
  const named =
    pipe.within(LENGTHS) &&
    pipe.input.every(
      ({ kind, requirement }) =>
        kind !== "validation" || !(requirement instanceof RegExp),
    ) &&
    (pipe.change === undefined || !targetOf(pipe));
  return named ? { ...leaf, accepts: pipe.accepts } : leaf;
}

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
    capitalized: false,
  };
  let { alphabet } = shape;
  const literals: [type: string, text: string][] = [];
  for (const { kind, type, requirement } of items) {
    if (kind === "transformation") {
      if (type === "to_upper_case") alphabet = keep(alphabet, /[A-Z\d]/);
      else if (type === "to_pascal_case") {
        alphabet = keep(alphabet, /[a-z\d]/);
        shape.capitalized = true;
      } else if (/^to_\w+_case$/.test(type)) {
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
    orderConflict(items) ??
    shape
  );
}

function orderConflict(items: readonly PipeItem[]): string | undefined {
  const bounds = (types: RegExp) =>
    edgesOf(items.filter(({ type }) => types.test(type))).sort();
  const min = bounds(/^(?:min|gt)_/).pop();
  const max = bounds(/^(?:max|lt)_/)[0];
  return min !== undefined && max !== undefined && min > max
    ? `the minimum ${quote(min)} exceeds the maximum ${quote(max)}`
    : undefined;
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
  const own = target.only
    ? []
    : ownWays(items, shape, certain, pipe, compileTarget);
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
  compileTarget: CompileTarget,
): Way<string>[] {
  const { formats, patterns } = shape;
  const checksum = formats.find(isChecksummed);
  if (checksum) return checksummed(checksum, shape, pipe.accepts);

  const ways: Way<string>[] = [];
  const time = formats.find(isChronological);
  if (time) {
    const covered = new Set([
      ...["string", "any", "unknown", "starts_with", time],
      ...["min_value", "max_value", "gt_value", "lt_value"],
    ]);
    const covers = certain && pipe.within(covered);
    for (const layout of chronological(
      time,
      readOrder(items, shape.startsWith),
    )) {
      ways.push(() => {
        const tier = layout();
        return typeof tier === "string" ? tier : { ...tier, certain: covers };
      });
    }
    // The bounds themselves may be written in a layout of their own.
    const edges = edgesOf(items).filter(pipe.accepts);
    if (edges.length > 0) ways.push(way((random) => pickOne(random, edges)));
  } else if (formats.includes("emoji")) {
    const draw = emoji({ ...shape, length: shape });
    ways.push(way(draw ?? "no sequence of emoji has the size asked for"));
  } else {
    const named = formats.find((type) => Object.hasOwn(FORMATS, type));
    if (named) ways.push(...formatWays(named, items, shape, certain, pipe));
  }
  if (!time) ways.push(...orderedWays(items, shape, compileTarget));
  if (patterns.length > 0) {
    ways.push(...patternWays(shape, certain, pipe));
  } else if (!time && !formats.some(isDescribed)) {
    ways.push(...freeWays(shape, certain, pipe));
  }
  return ways;
}

/** Whether the format has ways of its own, next to which noise is hopeless. */
const isDescribed = (type: string) =>
  type === "emoji" || Object.hasOwn(FORMATS, type);

/** A smaller maximum or a larger minimum rules out most realistic values. */
const REALISTIC_LENGTHS = { max: 20, min: 24 };

function formatWays(
  named: string,
  items: readonly PipeItem[],
  shape: Shape,
  certain: boolean,
  pipe: Pipe,
): Way<string>[] {
  const { realistic, frame, patterns = [], ...format } = FORMATS[named]!;
  const { startsWith, endsWith, includes } = shape;
  const own = items.find(({ type }) => type === named)!.requirement;
  // The format's own pattern is implied by the narrower ones below.
  const others = shape.patterns.filter((regex) => regex !== own);
  const ways: Way<string>[] = [];
  const free = startsWith === "" && includes.length === 0;
  if (others.length === 0 && free && endsWith === "") {
    if (pipe.within(new Set(["string", "any", "unknown", named]))) {
      const raw = lazily(() => patterned(shape, [patterns[0]!]));
      return [
        way(realistic!, {
          live: true,
          certain: certain && format.certain === true,
        }),
        way(raw, { live: true }),
      ];
    }
    if (
      shape.max >= REALISTIC_LENGTHS.max &&
      shape.min <= REALISTIC_LENGTHS.min
    ) {
      ways.push(way(realistic!, { live: true, attempts: REALISTIC_ATTEMPTS }));
    }
  }
  if (
    others.length === 0 &&
    free &&
    EMAIL_END.test(endsWith) &&
    frame?.endsWith
  ) {
    ways.push(
      way((_, faker) => faker.internet.username() + endsWith, {
        live: true,
        attempts: REALISTIC_ATTEMPTS,
      }),
    );
  }
  if (others.length > 0) {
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
  } else if (frame && startsWith + endsWith + includes.join("") !== "") {
    const framed = {
      ...shape,
      startsWith: startsWith || frame.startsWith,
      endsWith: endsWith || frame.endsWith,
      alphabet: keep(shape.alphabet, /[a-z\d]/),
    };
    ways.push(way(plain(framed)));
  }
  for (const narrow of patterns) {
    ways.push(() => way(patterned(shape, [narrow, ...others]))());
  }
  return ways;
}

const EMAIL_END = /^@[a-z\d.-]+$/i;
const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/** Prepares a draw when it is first needed, for one that rarely is. */
function lazily(prepare: () => Draw<string> | string): Draw<string> {
  let draw: Draw<string> | string | undefined;
  return (random, faker, path) => {
    draw ??= prepare();
    return typeof draw === "string" ? null : draw(random, faker, path);
  };
}

function patternWays(
  shape: Shape,
  certain: boolean,
  pipe: Pipe,
): Way<string>[] {
  const { patterns, bytes, graphemes } = shape;
  const covered = certain && pipe.within(MATCHED);
  const ways: Way<string>[] = [
    () => way(patterned(shape, patterns), { certain: covered, misses: true })(),
  ];
  // Bytes and graphemes were read as characters, of which there may be fewer.
  if (
    bytes.min + graphemes.min > 0 ||
    Math.min(bytes.max, graphemes.max) < Infinity
  ) {
    const loose: Shape = {
      ...shape,
      min: Math.max(shape.min, Math.ceil(bytes.min / 3), graphemes.min),
      max: Math.min(shape.max, bytes.max),
      soft: Math.min(shape.soft, 2 * graphemes.max),
      bytes: UNBOUNDED,
      graphemes: UNBOUNDED,
    };
    ways.push(() => way(patterned(loose, patterns))());
  }
  return ways;
}

/** Text nothing describes but its size, its ends and what it includes. */
function freeWays(shape: Shape, certain: boolean, pipe: Pipe): Way<string>[] {
  const { words, startsWith, includes, endsWith, alphabet } = shape;
  const ways: Way<string>[] = [];
  if (words.min + words.not.length > 0 || words.max < Infinity) {
    ways.push(...wordWays(shape));
  }
  const fixed = startsWith + includes.join("") + endsWith;
  const folded = pipe.strict.length < pipe.input.length;
  const lasting = folded
    ? /^[a-z\d]*$/.test(fixed) && (fixed === "" || !/[A-Z]/.test(alphabet))
    : /^[ -~]*$/.test(fixed);
  ways.push(
    way(plain(shape), {
      // One byte a character, and nothing a fold would change.
      certain: certain && lasting && !shape.capitalized && pipe.within(PLAIN),
      // Parts that only fit by overlapping are searched for.
      misses: fixed !== "",
    }),
  );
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

/** Texts the bounds of a pipe name, for want of anything between them. */
const edgesOf = (items: readonly PipeItem[]): string[] =>
  items
    .filter(isOrder)
    .map(({ requirement }) => requirement)
    .filter((edge) => typeof edge === "string");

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

const fixedLength = ({ startsWith, includes, endsWith }: Shape) =>
  startsWith.length + includes.join("").length + endsWith.length;

/** Text matching patterns, or the reason why there is none. */
function patterned(
  shape: Shape,
  patterns: readonly RegExp[],
): Draw<string> | string {
  const { min, max } = characterBounds(shape);
  const excluded = shape.excludes.map((text) => {
    const source = text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
    return new RegExp(
      text.length === 1 ? `^[^${source}]*$` : `^(?![\\s\\S]*${source})`,
    );
  });
  const result = planString({
    patterns: [...patterns, ...excluded],
    minLength: min,
    maxLength: max === Infinity ? undefined : max,
    softMaxLength: Math.max(shape.soft, fixedLength(shape) + ROOM),
    startsWith: shape.startsWith,
    endsWith: shape.endsWith,
    includes: shape.includes,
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
    return lower && !shape.capitalized
      ? text.toLowerCase()
      : upper
        ? text.toUpperCase()
        : text;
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

/** Free text between the fixed parts, or the reason why there is none. */
function plain(shape: Shape): Draw<string> | string {
  const { startsWith, endsWith, includes, alphabet, soft, not } = shape;
  const { min, max } = characterBounds(shape);
  const conflict = contradiction({ min, max }, "length");
  if (conflict) return conflict;
  if (min > LONGEST) return `strings of ${min} characters are not supported`;
  const middle = includes.join("");
  const fixed = fixedLength(shape);
  // The parts have to overlap, which is a matter of matching.
  if (fixed > max) return patterned(shape, []);
  const low = Math.max(0, min - fixed);
  const room = Math.max(soft - fixed, Math.min(soft, fixed === 0 ? 0 : ROOM));
  const high = Math.min(max - fixed, Math.max(low, room));
  if (alphabet === "" && low > 0) return "every character is excluded";
  let length = (random: Random) => intBetween(random, low, high);
  if (alphabet === "") length = () => 0;
  else if (not.length > 0) {
    const lengths = Array.from({ length: high - low + 1 }, (_, i) => low + i);
    const allowed = lengths.filter((free) => !not.includes(free + fixed));
    // Ruled out up to the cap: the next one allowed is as short as it gets.
    let next = high + 1;
    while (allowed.length === 0) {
      if (next + fixed > max) return "every length is excluded";
      if (!not.includes(next + fixed)) allowed.push(next);
      next++;
    }
    length = (random) => pickOne(random, allowed);
  }
  if (shape.capitalized) {
    return (random) => {
      const text = noise(random, length(random), alphabet);
      return (
        startsWith +
        text.charAt(0).toUpperCase() +
        text.slice(1) +
        middle +
        endsWith
      );
    };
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

/** Sentences of a given number of words. */
function wordWays(shape: Shape): Way<string>[] {
  const { words, alphabet, soft } = shape;
  const { min, max } = characterBounds(shape);
  const most = Math.min(words.max, Math.max(words.min, 5));
  const counts: number[] = [];
  for (let n = Math.max(1, words.min); n <= most; n++) {
    if (!words.not.includes(n) && 2 * n - 1 <= max) counts.push(n);
  }
  const ways: Way<string>[] = [];
  if (counts.length > 0) {
    const letters = keep(alphabet, /[a-z]/) || keep(alphabet, /[A-Z]/);
    ways.push(
      way(
        (random, faker) => {
          const count = pickOne(random, counts);
          return Array.from({ length: count }, () => faker.lorem.word()).join(
            " ",
          );
        },
        { attempts: REALISTIC_ATTEMPTS, live: true },
      ),
    );
    if (letters !== "") {
      ways.push(
        way((random) => {
          const count = pickOne(random, counts);
          const spaces = count - 1;
          const least = Math.max(count, min - spaces);
          const letterCount = intBetween(
            random,
            least,
            Math.max(least, Math.min(max - spaces, soft, 6 * count)),
          );
          // The words share the letters evenly, the first ones the remainder.
          const parts: string[] = [];
          for (let i = 0; i < count; i++) {
            const extra = i < letterCount % count ? 1 : 0;
            const size = Math.floor(letterCount / count) + extra;
            parts.push(noise(random, size, letters));
          }
          return parts.join(" ");
        }),
      );
    }
  }
  if (words.min === 0) ways.push(way(() => ""));
  return ways;
}

const isOrder = ({ type }: PipeItem) => /^(?:min|max|gt|lt)_value$/.test(type);

/** Texts that compare as wanted to what `minValue()` and others name. */
function orderedWays(
  items: readonly PipeItem[],
  shape: Shape,
  compileTarget: CompileTarget,
): Way<string>[] {
  const bounds = items.filter(isOrder);
  if (bounds.length === 0) return [];
  const { min, max } = characterBounds(shape);
  const { alphabet, soft, endsWith } = shape;
  const room = Math.min(max, Math.max(soft, min)) - endsWith.length;
  const free = (random: Random, most: number) =>
    most < 1
      ? ""
      : noise(
          random,
          intBetween(random, min > soft ? most : 1, most),
          alphabet,
        );
  const edges = edgesOf(items);
  const ways: Way<string>[] = [];
  if (edges.length > 0) {
    const first = [...alphabet].filter((character) =>
      edges.every((edge) => character < edge),
    );
    ways.push(
      // Longer than a minimum, or starting before a maximum.
      way((random) => {
        const edge = pickOne(random, edges);
        return edge + free(random, room - edge.length) + endsWith;
      }),
      way((random) =>
        first.length === 0
          ? null
          : pickOne(random, first) + free(random, room - 1) + endsWith,
      ),
      way((random) => pickOne(random, edges)),
    );
  }
  // Next to a number, a text is compared as the number it writes.
  if (bounds.some(({ requirement }) => typeof requirement === "number")) {
    ways.push(...numericWays("number", bounds, shape, compileTarget));
  }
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
