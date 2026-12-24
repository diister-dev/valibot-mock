/** Strings: what the pipe asks for, and the ways to draw it. */
import {
  type Bounds,
  contradiction,
  type Draw,
  drawFrom,
  impossible,
  type Leaf,
  type LeafDefaults,
  LeafFailure,
  type LeafSchema,
  listed,
  oneOf,
  type Pipe,
  readBounds,
  roleOf,
  typeOf,
  type Way,
} from "./leaf-pipe.ts";
import {
  chronological,
  FORMATS,
  isChronological,
  type Parts,
  withChecksum,
} from "./leaf-formats.ts";
import { hintsFor, limitsOf, ORDERS } from "./leaf-number.ts";
import { planString } from "./pattern-string.ts";
import { characters, intBetween, pickOne } from "./random.ts";
import { type PipeItem, setOf } from "./schema.ts";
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
  bytes: Bounds;
  graphemes: Bounds;
  words: Bounds;
  parts: Parts;
  /** Prefixes and other fixed parts included. */
  patterns: RegExp[];
}

/** What free text of an allowed length meets, one byte a character. */
const SIZES = setOf(
  "string any unknown length min_length max_length non_empty empty bytes " +
    "min_bytes max_bytes graphemes min_graphemes max_graphemes trim " +
    "trim_start trim_end normalize to_lower_case to_upper_case",
);

/** Constraints a value found from the name of the field can be tried against. */
const LENGTHS = new Set([
  ...SIZES,
  ...["not_length", "not_bytes", "not_graphemes"],
]);

/** Formats of which a name can tell more. */
const NAMED = new Set<string>([
  "url",
  "iso_date",
  "iso_date_time",
  "iso_date_time_second",
  "iso_timestamp",
] satisfies SemanticKind[]);

/** What `planString` checks on every string it returns. */
const MATCHED = setOf(
  "string any unknown regex length min_length max_length non_empty empty " +
    "starts_with ends_with includes excludes base64 bic cuid2 decimal digits " +
    "hash hex_color hexadecimal isrc jws_compact mac mac48 mac64 nanoid " +
    "octal slug ulid",
);

/** Formats whose realistic values are right by construction. */
const BUILT = setOf(
  "uuid ip ipv4 ipv6 iso_date iso_date_time iso_date_time_second " +
    "iso_timestamp iso_time iso_time_second iso_week",
);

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
  const { change, input, inputs } = pipe;
  const conversion = change && typeOf(change);
  if (conversion === "parse_json") return jsonLeaf(pipe, compileTarget);
  if (conversion === "parse_boolean") return oneOf(booleanWords(change!), pipe);

  const own = inputs.flatMap((items) =>
    textWays(items, defaults.defaultStringMaxLength, pipe),
  );
  const ways = change ? withTarget(own, pipe, compileTarget) : own;
  const regex = input.find(({ requirement }) => requirement instanceof RegExp);
  const pattern = regex && String(regex.requirement);
  // Running every regex once more would double the cost of a draw.
  const isSure =
    regex !== undefined &&
    (BUILT.has(regex.type)
      ? pipe.within(new Set(["string", "any", "unknown", regex.type]))
      : ways.length === 1 && pipe.within(MATCHED));
  const leaf = drawFrom(
    ways,
    isSure ? { ...pipe, accepts: () => true } : pipe,
    pattern === undefined ? "string" : `string matching ${pattern}`,
    pattern === undefined
      ? { attempts: Math.max(ATTEMPTS, defaults.maxRegexAttempts), met: SIZES }
      : { attempts: defaults.maxRegexAttempts, pattern },
  );
  const kind = kindOf(pipe);
  const { accepts, rest } = pipe;
  if (kind === "number" || kind === "bigint") {
    return { ...leaf, kind, accepts, limits: limitsOf(rest) };
  }
  const { min, max } = readBounds(input, ["length"]);
  const limits = { min, max, usual: defaults.defaultStringMaxLength };
  return { ...leaf, kind, accepts, limits };
}

/** What a string has to be, for a value found from the name of the field. */
function kindOf(pipe: Pipe): SemanticKind {
  const read = pipe.change
    ? targetOf(pipe)?.type
    : pipe.input.some(({ type }) => type === "decimal") && "number";
  if (read === "number" || read === "bigint") return read;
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
    (pipe.change === undefined ||
      (typeOf(pipe.change) !== "to_boolean" &&
        (read ?? "string") === "string"));
  return isFree ? "string" : "constrained";
}

/** Free characters that long fixed parts still leave under the usual cap. */
const ROOM = 8;

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** How each fixed part reads as a pattern. */
const FIXED: Readonly<Record<string, (text: string) => string>> = {
  starts_with: (text) => `^${text}`,
  ends_with: (text) => `${text}$`,
  includes: (text) => text,
  excludes: (text) => `^(?![\\s\\S]*${text})`,
};

function readShape(items: readonly PipeItem[], soft: number): Shape {
  const parts = { startsWith: "", middle: "", endsWith: "" };
  const patterns: RegExp[] = [];
  const isUnicode = items.some(
    ({ requirement }) =>
      requirement instanceof RegExp && /[uv]/.test(requirement.flags),
  );
  for (const { type, requirement } of items) {
    let kind: string | undefined = type;
    let text = requirement;
    if (requirement instanceof RegExp) {
      patterns.push(requirement);
      [kind, text] = literalOf(requirement) ?? [];
    } else if (typeof text === "string" && Object.hasOwn(FIXED, type)) {
      const source = FIXED[type]!(escaped(text));
      patterns.push(new RegExp(source, isUnicode ? "u" : ""));
    }
    if (typeof text !== "string") continue;
    if (kind === "starts_with")
      parts.startsWith = longer(parts.startsWith, text);
    else if (kind === "ends_with")
      parts.endsWith = longer(parts.endsWith, text);
    else if (kind === "includes") parts.middle += text;
  }
  const { min, max } = readBounds(items, ["length"]);
  return {
    min,
    max,
    soft: Math.max(soft, lengthOf(parts) + Math.min(soft, ROOM)),
    bytes: readBounds(items, ["bytes"]),
    graphemes: readBounds(items, ["graphemes"]),
    words: readBounds(items, ["words"]),
    parts,
    patterns,
  };
}

const longer = (a: string, b: string) => (a.length < b.length ? b : a);

const lengthOf = ({ startsWith, middle, endsWith }: Parts) =>
  startsWith.length + middle.length + endsWith.length;

/** The fixed part that a regex without any operator is, `/@example\.com$/`. */
function literalOf({ source, flags }: RegExp): [string, string] | null {
  const found = /^(\^?)((?:[^\\^$.*+?()[\]{}|]|\\[^\w\s])+)(\$?)$/.exec(source);
  if (!found || /[imy]/.test(flags)) return null;
  const [, start, text, end] = found;
  if (start && end) return null;
  const kind = start ? "starts_with" : end ? "ends_with" : "includes";
  return [kind, text!.replace(/\\(.)/g, "$1")];
}

const isBounded = ({ min, max, not }: Bounds) =>
  min > 0 || max < Infinity || not.length > 0;

/** The ways to draw a string from what its own pipe says of it. */
function textWays(
  items: readonly PipeItem[],
  soft: number,
  pipe: Pipe,
): Way<string>[] {
  const shape = readShape(items, soft);
  const { bytes, graphemes, words, parts, patterns } = shape;
  const reason =
    contradiction(shape, "length") ??
    contradiction(bytes, "byte count") ??
    contradiction(graphemes, "grapheme count") ??
    contradiction(words, "word count");
  if (reason) return [() => reason];

  const ways: Way<string>[] = [];
  const time = items.find(({ type }) => isChronological(type));
  const named = items.find(({ type }) => Object.hasOwn(FORMATS, type));
  if (time) {
    ways.push(...chronological(time.type, items, parts.startsWith));
    // The pattern alone would draw any year, and the 31st of any month.
    for (const recent of [[...patterns, /^202/], patterns]) {
      ways.push(() => {
        const like = patterned(shape, recent);
        if (typeof like === "string") return like;
        return (random, faker, path) =>
          like(random, faker, path)?.replace(
            /^(\d{4}-\d\d-)(?:29|3[01])/,
            "$128",
          ) ?? null;
      });
    }
  } else if (named) {
    ways.push(...formatWays(named, shape, pipe));
  } else if (isBounded(words)) {
    ways.push(...wordWays(shape));
  }
  if (patterns.length > 0) {
    ways.push(() => patterned(shape, patterns));
    // Matches may take several bytes a character, or several characters each.
    if (isBounded(bytes) || isBounded(graphemes)) {
      ways.push(() => patterned(loosened(shape), patterns));
    }
  } else if (!named) {
    const { change } = pipe;
    if (change && typeOf(change) === "to_boolean" && shape.min === 0) {
      // Any other text is true.
      ways.push(() => {
        const draw = freeText(shape);
        if (typeof draw === "string") return draw;
        return (random, faker, path) =>
          random() < 0.5 ? "" : draw(random, faker, path);
      });
    }
    ways.push(() => freeText(shape));
    // Not drawn above: it is the only text that some conversions make false.
    if (shape.min === 0) ways.push(() => () => "");
  }
  return ways;
}

function formatWays(named: PipeItem, shape: Shape, pipe: Pipe): Way<string>[] {
  const { realistic, fit, patterns, isChecksummed, soft } =
    FORMATS[named.type]!;
  const { parts } = shape;
  const ways: Way<string>[] = [];
  if (realistic) {
    const draw: Draw<string> =
      fit && lengthOf(parts) > 0
        ? (random, faker, path) => {
            const value = realistic(random, faker, path)!;
            const isFit =
              value.startsWith(parts.startsWith) &&
              value.includes(parts.middle) &&
              value.endsWith(parts.endsWith);
            return isFit ? value : fit(value, parts, faker.lorem.word());
          }
        : realistic;
    ways.push(
      () => draw,
      () => (random, faker, path) => draw(random, faker, path)!.toLowerCase(),
    );
  }
  // The format's own pattern is implied by the narrower ones.
  const others = shape.patterns.filter((regex) => regex !== named.requirement);
  const loose = loosened(shape);
  loose.soft = Math.max(loose.soft, soft ?? 0);
  for (const narrow of patterns) {
    ways.push(() => {
      const draw = patterned(loose, [narrow, ...others]);
      if (typeof draw === "string" || !isChecksummed) return draw;
      return (random, faker, path) => {
        const text = draw(random, faker, path);
        return text && withChecksum(text, random, pipe.accepts);
      };
    });
  }
  return ways;
}

/** Lengths in characters, each being one byte and one grapheme. */
function characterBounds({ min, max, bytes, graphemes }: Shape) {
  return {
    min: Math.max(min, bytes.min, graphemes.min),
    max: Math.min(max, bytes.max, graphemes.max),
  };
}

const UNBOUNDED: Bounds = { min: 0, max: Infinity, not: [] };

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

/** Text matching patterns, or the reason why there is none. */
function patterned(
  shape: Shape,
  patterns: readonly RegExp[],
): Draw<string> | string {
  const { min, max } = characterBounds(shape);
  const result = planString({
    patterns,
    minLength: min,
    maxLength: max === Infinity ? undefined : max,
    softMaxLength: shape.soft,
  });
  if ("infeasible" in result) return result.infeasible;
  const { plan } = result;
  return (random) => plan.draw(random);
}

const LONGEST = 1 << 24;

function freeText(shape: Shape): Draw<string> | string {
  const { min, max } = characterBounds(shape);
  if (min > max) return "no text has the length and the bytes asked for";
  if (min > LONGEST) return `strings of ${min} characters are not supported`;
  const high = Math.min(max, Math.max(min, shape.soft));
  // An empty text is a poor example of one.
  const low = Math.max(min, Math.min(1, high));
  return (random) => characters(random, intBetween(random, low, high));
}

/** Texts of a given number of words. */
function wordWays(shape: Shape): Way<string>[] {
  const { min, max } = shape.words;
  const { startsWith, middle, endsWith } = shape.parts;
  if (max === 0) return [() => () => ""];
  const least = Math.max(1, min);
  const most = Math.max(least, Math.min(max, min + 4));
  const ways: Way<string>[] = [
    () => (random, faker) =>
      startsWith +
      faker.lorem.words(intBetween(random, least, most)) +
      middle +
      endsWith,
  ];
  for (const word of ["[A-Za-z]+", "\\S+"]) {
    const spaced = `^(?:${word} ){${least - 1},${most - 1}}${word}$`;
    const all = [...shape.patterns, new RegExp(spaced)];
    ways.push(() => patterned(shape, all));
  }
  return ways;
}

/** The type a validation is for, which its requirement often tells. */
export function typeAsked({ type, requirement }: PipeItem): string {
  if (/value$|multiple_of/.test(type)) {
    return requirement instanceof Date ? "date" : typeof requirement;
  }
  return /integer|finite/.test(type) ? "number" : "string";
}

/** Types written as text that a conversion reads back. */
const TARGETS: Readonly<Record<string, string>> = {
  to_number: "number",
  to_bigint: "bigint",
  to_date: "date",
  to_string: "string",
  parse_json: "json",
  parse_boolean: "boolean",
};

/**
 * What the text is turned into, as far as it can be told. After a function
 * nobody can read, a schema of another type still tells what it returns:
 * `pipe(string(), transform((s) => new Date(s)), date())`.
 */
export function targetOf(
  pipe: Pipe,
): { type: string; isGuessed: boolean } | null {
  const type = TARGETS[typeOf(pipe.change!)];
  if (type) return { type, isGuessed: false };
  if (!["transform", "raw_transform"].includes(pipe.change!.type)) return null;
  const next = pipe.rest.find(({ kind }) => kind !== "metadata");
  const asked = next?.kind === "validation" ? typeAsked(next) : next?.type;
  // Most functions from text to text do with any, but a format is seldom met
  // by chance: more likely, the function cleans what already is close to it.
  const isMet =
    asked === "string" &&
    !pipe.rest.some(({ requirement }) => requirement instanceof RegExp);
  return asked !== undefined && !isMet && Object.hasOwn(WRITERS, asked)
    ? { type: asked, isGuessed: true }
    : null;
}

const isoUpTo = (end: number) => (value: Date) =>
  value.toISOString().slice(0, end);

/** How to write each type so that it is read back, the usual way first. */
const WRITERS: Readonly<Record<string, readonly ((v: never) => string)[]>> = {
  string: [String],
  number: [String],
  bigint: [String],
  boolean: [String],
  date: [isoUpTo(24), isoUpTo(10), isoUpTo(16), isoUpTo(19)],
};

const INTEGER: PipeItem = { kind: "validation", type: "integer" };

/** `own`, after texts read back as a number, a bigint or a date that suits. */
function withTarget(
  own: readonly Way<string>[],
  pipe: Pipe,
  compileTarget: CompileTarget,
): readonly Way<string>[] {
  const target = targetOf(pipe);
  if (target === null) return own;
  const { type, isGuessed } = target;
  const { min } =
    type === "date" ? UNBOUNDED : readBounds(pipe.input, ["length"]);
  const written = hintsFor(type, pipe.input, true).flatMap((hints) => {
    const items = [...hints, ...pipe.rest];
    // `transform(parseInt)` drops what an integer does not have.
    if (pipe.change!["operation"] === Number.parseInt) items.push(INTEGER);
    const leaf = compileTarget({ type }, items);
    return WRITERS[type]!.map(
      (write): Way<string> =>
        () => {
          if (leaf.impossible !== undefined) return leaf.impossible;
          return (random, faker, path) => {
            try {
              const text = write(leaf.draw(random, faker, path) as never);
              return text.padStart(min, "0");
            } catch (error) {
              if (error instanceof LeafFailure) return null;
              throw error;
            }
          };
        },
    );
  });
  if (!isGuessed) return [...written, ...own];
  // A guess is wrong at times: the usual text is then drawn as well.
  const usual = own[0]!();
  return typeof usual === "string"
    ? own
    : [
        ...written.map(
          (way): Way<string> =>
            () => {
              const guess = way();
              if (typeof guess === "string") return guess;
              return (random, faker, path) =>
                (random() < 0.75 ? guess : usual)(random, faker, path);
            },
        ),
        ...own,
      ];
}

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

function jsonLeaf(pipe: Pipe, compileTarget: CompileTarget): Leaf<string> {
  const { rest } = pipe;
  const at = rest.findIndex(({ kind }) => kind === "schema");
  let draw: Draw<string> = (random) =>
    JSON.stringify({ [pickOne(random, KEYS)]: intBetween(random, 0, 1000) });
  if (at >= 0) {
    const leaf = compileTarget(
      rest[at] as unknown as LeafSchema,
      rest.slice(at + 1),
    );
    if (leaf.impossible !== undefined) return impossible(leaf.impossible);
    draw = (random, faker, path) =>
      JSON.stringify(leaf.draw(random, faker, path)) ?? null;
  }
  return drawFrom([() => draw], pipe, "JSON text");
}

const KEYS = ["id", "count", "size", "total"];
