/**
 * Scalar schemas: everything the pipe asks for is worked out once, and drawing
 * a value is then a call to a function made for it.
 */
import type { Faker } from "@faker-js/faker";
import { MockGenerationError } from "./errors.ts";
import { blobLeaf, instanceLeaf } from "./leaf-objects.ts";
import { bigintLeaf, dateLeaf, numberLeaf } from "./leaf-number.ts";
import {
  type Draw,
  drawFrom,
  impossible,
  type Leaf,
  type LeafDefaults,
  LeafFailure,
  type LeafSchema,
  oneOf,
  type Pipe,
  type PipeItem,
  readPipe,
  roleOf,
} from "./leaf-pipe.ts";
import { stringLeaf } from "./leaf-string.ts";
import { characters, intBetween, randomOf } from "./random.ts";
import type { SemanticGenerator } from "./semantics.ts";

export type { LeafDefaults, LeafSchema, PipeItem } from "./leaf-pipe.ts";
export { collectionBounds } from "./leaf-objects.ts";

export interface LeafPlan {
  /**
   * Draws an input of the schema. `semantic` is what the name of the field
   * suggests, used when nothing in the schema says more than a length. Throws
   * a {@link MockGenerationError} naming `path` when no value can be drawn.
   */
  draw(faker: Faker, path: string, semantic: SemanticGenerator | null): unknown;
  /** Every drawn value passes the whole pipe: it needs no parse to tell. */
  proven: boolean;
  /** Set when no value exists, to why: `draw` always throws. */
  impossible?: string;
}

const SEMANTIC_ATTEMPTS = 5;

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
  const { draw, accepts, proven } = leaf;
  const plan: LeafPlan = {
    proven,
    draw(faker, path, semantic) {
      try {
        if (semantic !== null && accepts) {
          for (let attempt = 0; attempt < SEMANTIC_ATTEMPTS; attempt++) {
            const value: unknown = semantic(faker);
            if (typeof value === "string" && accepts(value)) return value;
          }
        }
        return draw(randomOf(faker), faker, path);
      } catch (error) {
        throw failure(error, path, type);
      }
    },
  };
  if (leaf.impossible !== undefined) plan.impossible = leaf.impossible;
  return plan;
}

function failure(error: unknown, path: string, schemaType: string): Error {
  if (error instanceof MockGenerationError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const own = error instanceof LeafFailure;
  const pattern = own ? error.pattern : undefined;
  const text =
    pattern === undefined || message.includes(pattern)
      ? message
      : `${message} (pattern ${pattern})`;
  return new MockGenerationError(
    `Cannot generate a value of type "${schemaType}" at "${path}": ${text}`,
    // A failure found here has nothing more to tell than its message.
    { path, schemaType, pattern, cause: own ? undefined : error },
  );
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
      return numberLeaf(pipe);
    case "bigint":
      return bigintLeaf(pipe);
    case "date":
      return dateLeaf(pipe);
    case "boolean":
      return oneOf([true, false], pipe);
    case "literal":
      return oneOf([schema["literal"]], pipe);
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
      return checked(() => Symbol("mock"), pipe, "symbol");
    case "function":
      return checked(() => () => undefined, pipe, "function");
    case "promise":
      return checked(() => Promise.resolve(), pipe, "promise");
    case "file":
      return blobLeaf(pipe, true);
    case "blob":
      return blobLeaf(pipe, false);
    case "instance":
      return compileInstance(schema, pipe);
    case "any":
    case "unknown":
      return narrowed(pipe, defaults) ?? anything(pipe, defaults);
    case "custom":
      return customLeaf(schema, pipe);
    case "never":
      return impossible("never accepts no value");
    default:
      return null;
  }
}

function checked<T>(draw: Draw<T>, pipe: Pipe, subject: string): Leaf<T> {
  return pipe.within(NOTHING)
    ? { proven: pipe.known, draw }
    : drawFrom([() => ({ draw, live: true })], pipe, 20, subject);
}

const NOTHING: ReadonlySet<string> = new Set();

/** A schema of any type, or a stand-in when only the caller could draw it. */
function compileTarget(
  schema: LeafSchema,
  rest: readonly PipeItem[],
  defaults: LeafDefaults,
): Leaf {
  const leaf = compile(schema, rest, defaults);
  if (leaf) return leaf;
  const nested = defaults.compileNested?.(schema);
  if (nested) {
    return { proven: false, draw: (_, faker, path) => nested(faker, path) };
  }
  const list = /array|tuple/.test(schema.type);
  return { proven: false, draw: () => (list ? [] : {}) };
}

/** `any` and `unknown` take the type a schema later in the pipe gives them. */
function narrowed(pipe: Pipe, defaults: LeafDefaults): Leaf | null {
  const { items } = pipe;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.kind === "schema" && !["any", "unknown"].includes(item.type)) {
      const rest = [...items.slice(0, i), ...items.slice(i + 1)];
      return compileTarget(item, rest, defaults);
    }
    const role = roleOf(item);
    if (role !== "constraint" && role !== "unknown") return null;
  }
  return null;
}

/** Without a schema to tell the type, the validations often do. */
function anything(pipe: Pipe, defaults: LeafDefaults): Leaf {
  const validations = pipe.input.filter(({ kind }) => kind === "validation");
  for (const { type, requirement } of validations) {
    const target = /value$|multiple_of/.test(type)
      ? requirement instanceof Date
        ? "date"
        : typeof requirement
      : /integer|finite/.test(type)
        ? "number"
        : "string";
    if (["string", "number", "bigint", "date"].includes(target)) {
      return compileTarget({ type: target }, pipe.items, defaults);
    }
  }
  return checked((_, faker) => faker.lorem.word(), pipe, "value");
}

function compileInstance(schema: LeafSchema, pipe: Pipe): Leaf {
  const target = schema["class"];
  if (target === Date) return dateLeaf(pipe);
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
      throw new LeafFailure(
        "its check refuses every value tried;" +
          " give the field a fake() or a resolve() hook",
      );
    },
  };
}
