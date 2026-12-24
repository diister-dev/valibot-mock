/**
 * Scalar schemas: everything the pipe asks for is worked out once, and drawing
 * a value is then a call to a function made for it.
 */
import type { Faker } from "@faker-js/faker";
import { cannotGenerate, messageOf, MockGenerationError } from "./errors.ts";
import { blobLeaf, instanceLeaf } from "./leaf-objects.ts";
import {
  atLeast,
  bigintLeaf,
  dateLeaf,
  numberLeaf,
  readNumber,
} from "./leaf-number.ts";
import {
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
  readPipe,
} from "./leaf-pipe.ts";
import { stringLeaf, targetOf, typeAsked } from "./leaf-string.ts";
import { characters, intBetween, randomOf } from "./random.ts";
import type { Room, SemanticKind } from "./semantic-ranges.ts";
import type { Meaning } from "./semantics.ts";

export type { LeafDefaults, LeafSchema } from "./leaf-pipe.ts";
export type { PipeItem } from "./schema.ts";
export { collectionBounds } from "./leaf-objects.ts";
import type { PipeItem } from "./schema.ts";

export interface LeafPlan {
  /**
   * Draws an input of the schema. `meaning` is what the name of the field
   * suggests, used when nothing in the schema says more than a length, and
   * `linked` what follows from the fields next to it, used wherever the schema
   * accepts it. Throws a {@link MockGenerationError} naming `path` when no
   * value can be drawn.
   */
  draw(
    faker: Faker,
    path: string,
    meaning: Meaning | null,
    linked?: Meaning | null,
  ): unknown;
  /** Every drawn value passes the whole pipe: it needs no parse to tell. */
  proven: boolean;
  /** Whether the name of the field may tell something of its value. */
  named: boolean;
}

const SEMANTIC_ATTEMPTS = 5;
/** What follows from given values hardly changes from one draw to the next. */
const LINKED_ATTEMPTS = 2;

/** What a name has to know of a field to suggest a value for it. */
interface Field {
  type: string;
  kind: SemanticKind;
  accepts: (value: unknown) => boolean;
  limits: Room | undefined;
}

/** A value that a name suggests and the schema accepts, or `undefined`. */
function suggest(
  meaning: Meaning,
  { type, kind, accepts, limits }: Field,
  faker: Faker,
  attempts: number,
): unknown {
  const isNumeric = kind === "number" || kind === "bigint";
  for (let attempt = 0; attempt < attempts; attempt++) {
    const drawn = meaning(faker, kind, limits);
    if (drawn === undefined) return undefined;
    if (isNumeric && type === "string") {
      // The text of a number, in whole units where decimals are refused.
      if (accepts(String(drawn))) return String(drawn);
      const whole = String(Math.round(Number(drawn)));
      if (accepts(whole)) return whole;
      continue;
    }
    const value = drawn;
    if (typeof value !== type && !(value instanceof Date)) continue;
    if (accepts(value)) return value;
    // A price in whole units, or in cents.
    if (type === "number" && accepts(Math.round(value as number))) {
      // `+ 0` turns -0 into 0.
      return Math.round(value as number) + 0;
    }
  }
  return undefined;
}

const isNegative = (value: unknown): boolean =>
  typeof value === "string"
    ? value.startsWith("-")
    : (typeof value === "number" || typeof value === "bigint") && value < 0;

const opposite = (value: unknown): unknown =>
  typeof value === "string" ? value.slice(1) : -(value as number);

/**
 * Replaces a negative number that a schema allows without asking for it: by
 * its opposite, or by a draw from 0 on where a maximum refuses that one.
 * `null` when only the drawn value will do.
 */
function unsigned(
  schema: LeafSchema,
  items: readonly PipeItem[],
  defaults: LeafDefaults,
  { type, kind, accepts, limits }: Field,
) {
  if (kind !== "number" && kind !== "bigint") return null;
  if (limits?.min !== undefined || (limits?.max ?? 1) <= 0) return null;
  // Few need one: made for the first number that does.
  let natural: Leaf | null | undefined;
  return (value: unknown, faker: Faker, path: string): unknown => {
    if (!isNegative(value)) return value;
    const other = opposite(value);
    if (accepts(other)) return other;
    try {
      if (natural === undefined) {
        // In a text, once it is read as a number.
        const { change } = readPipe(items);
        const at = type === "string" && change ? items.indexOf(change) + 1 : 0;
        const asked = items.toSpliced(at, 0, atLeast(0));
        natural = compile(schema, asked, defaults);
      }
      if (natural) return natural.draw(randomOf(faker), faker, path) ?? value;
    } catch {
      // A check wants it negative.
      natural = null;
    }
    return value;
  };
}

/**
 * Plans the drawing of a scalar schema, or returns null for another type.
 *
 * `pipe` is the whole pipe without its head, piped schemas flattened in order.
 * Never throws: a schema without any value gets a plan whose draw does.
 */
export function compileLeaf(
  schema: LeafSchema,
  pipe: readonly PipeItem[],
  defaults: LeafDefaults,
): LeafPlan | null {
  const { type } = schema;
  let leaf: Leaf | null;
  try {
    leaf = compile(schema, pipe, defaults);
  } catch (error) {
    // A malformed requirement: reported where a value is wanted.
    leaf = impossible(`its pipe cannot be read (${String(error)})`);
  }
  if (!leaf) return null;
  const { draw, kind, accepts, limits, proven } = leaf;
  const field = kind && accepts ? { type, kind, accepts, limits } : null;
  const isTold = field !== null && kind !== "constrained";
  const natural = field && unsigned(schema, pipe, defaults, field);
  return {
    proven,
    named: field !== null,
    draw(faker, path, meaning, linked = null) {
      try {
        if (linked !== null && field !== null) {
          const value = suggest(linked, field, faker, LINKED_ATTEMPTS);
          if (value !== undefined) return value;
        }
        if (meaning !== null && isTold) {
          const value = suggest(meaning, field, faker, SEMANTIC_ATTEMPTS);
          if (value !== undefined) return value;
        }
        const value = draw(randomOf(faker), faker, path);
        return natural && meaning?.isPositive
          ? natural(value, faker, path)
          : value;
      } catch (error) {
        throw failure(error, path, type);
      }
    },
  };
}

function failure(error: unknown, path: string, schemaType: string): Error {
  if (error instanceof MockGenerationError) return error;
  const message = messageOf(error);
  const own = error instanceof LeafFailure;
  const pattern = own ? error.pattern : undefined;
  const text =
    pattern === undefined || message.includes(pattern)
      ? message
      : `${message} (pattern ${pattern})`;
  return cannotGenerate(text, {
    path,
    schemaType,
    pattern,
    // A failure found here has nothing more to tell than its message.
    cause: own ? undefined : error,
  });
}

function compile(
  schema: LeafSchema,
  items: readonly PipeItem[],
  defaults: LeafDefaults,
): Leaf | null {
  const pipe = readPipe(items);
  switch (schema.type) {
    case "string":
      return stringLeaf(pipe, defaults, (target, rest) =>
        compileTarget(target, rest, defaults),
      );
    case "number":
      return named(numberLeaf(pipe), "number", pipe);
    case "bigint":
      return named(bigintLeaf(pipe), "bigint", pipe);
    case "date":
      return named(dateLeaf(pipe), "date", pipe);
    case "boolean":
      return named(oneOf([true, false], pipe), "boolean", pipe);
    case "literal":
      return Number.isNaN(schema["literal"])
        ? impossible("NaN equals no value, not even itself")
        : oneOf([schema["literal"]], pipe);
    case "picklist":
      return oneOf(schema["options"] as unknown[], pipe);
    case "enum":
      // Without the names a numeric enum also maps its values to.
      return oneOf(schema["options"] as unknown[], pipe);
    case "null":
      return oneOf([null], pipe);
    case "undefined":
    case "void":
      return oneOf([undefined], pipe);
    case "nan":
      return oneOf([Number.NaN], pipe);
    case "symbol":
      return drawFrom([() => () => Symbol("mock")], pipe, "symbol");
    case "function":
      return drawFrom([() => () => () => undefined], pipe, "function");
    case "promise":
      return drawFrom([() => () => Promise.resolve()], pipe, "promise");
    case "file":
      return blobLeaf(pipe, true);
    case "blob":
      return blobLeaf(pipe, false);
    case "instance":
      return compileInstance(schema, pipe);
    case "any":
    case "unknown":
      return anything(pipe, defaults);
    case "custom":
      return customLeaf(schema, pipe);
    case "never":
      return impossible("it accepts no value");
    default:
      return null;
  }
}

/** A name has nothing to add to a list of values. */
function named(leaf: Leaf, kind: SemanticKind, pipe: Pipe): Leaf {
  const { input, accepts } = pipe;
  if (listed(input)) return leaf;
  if (input.length > 0 && (kind === "number" || kind === "bigint")) {
    const { limits, accepts: judge } = readNumber(pipe);
    return {
      ...leaf,
      kind,
      limits,
      accepts: kind === "number" ? judge : accepts,
    };
  }
  return { ...leaf, kind, accepts };
}

/** A schema of any type, those that hold others drawn by the caller. */
function compileTarget(
  schema: LeafSchema,
  rest: readonly PipeItem[],
  defaults: LeafDefaults,
): Leaf {
  const leaf = compile(schema, rest, defaults);
  if (leaf) return leaf;
  const nested = defaults.compileNested(schema);
  return { proven: false, draw: (_, faker, path) => nested(faker, path) };
}

/** Without a schema to tell the type, the validations often do. */
function anything(pipe: Pipe, defaults: LeafDefaults): Leaf {
  const asked = pipe.input
    .filter(({ kind }) => kind === "validation")
    .map(typeAsked)
    .find((type) => ["string", "number", "bigint", "date"].includes(type));
  // What gets converted is mostly a text: a query parameter, a form field.
  const isRead = pipe.change !== undefined && targetOf(pipe) !== null;
  const type = asked ?? (isRead ? "string" : undefined);
  return type === undefined
    ? drawFrom([() => (_, faker) => faker.lorem.word()], pipe, "value")
    : compileTarget({ type }, pipe.items, defaults);
}

function compileInstance(schema: LeafSchema, pipe: Pipe): Leaf {
  const target = schema["class"];
  if (target === Date) return named(dateLeaf(pipe), "date", pipe);
  if (target === Blob || target === File)
    return blobLeaf(pipe, target === File);
  return instanceLeaf(schema, pipe);
}

/** Values of every common type and shape, for a check nobody can read. */
const GUESSES: readonly Draw<unknown>[] = [
  (_, faker) => faker.lorem.word(),
  (random) => intBetween(random, 1, 1000),
  (random) => random() * 100,
  (random) => random() < 0.5,
  (random) => characters(random, 12),
  (_, faker) => faker.internet.email(),
  (_, faker) => faker.internet.url(),
  (_, faker) => faker.string.uuid(),
  (random) => String(intBetween(random, 1, 1000)),
  (_, faker) => faker.date.past(),
  (_, faker) => faker.date.past().toISOString(),
  (random) => BigInt(intBetween(random, 1, 1000)),
  () => ({}),
  () => [],
  (_, faker) => [faker.lorem.word()],
  () => null,
  () => undefined,
  () => () => undefined,
  () => new Map(),
  () => new Set(),
];

const CUSTOM_ROUNDS = 25;

function customLeaf(schema: LeafSchema, pipe: Pipe): Leaf {
  const check = schema["check"] as (input: unknown) => unknown;
  return {
    proven: false,
    draw(random, faker, path) {
      for (let round = 0; round < CUSTOM_ROUNDS; round++) {
        for (const guess of GUESSES) {
          const value = guess(random, faker, path);
          let accepted: unknown;
          try {
            accepted = check(value);
            // The verdict of an asynchronous check comes with the parse.
            if (accepted instanceof Promise) accepted.catch(() => {});
          } catch {
            // Written for the values of its type, it chokes on the others.
            continue;
          }
          if (accepted && pipe.accepts(value)) return value;
        }
      }
      const { message } = schema;
      throw new LeafFailure(
        "its check refuses every value tried" +
          `${typeof message === "string" ? `: ${message}` : ""};` +
          " give the field a fake() or a resolve() hook",
      );
    },
  };
}
