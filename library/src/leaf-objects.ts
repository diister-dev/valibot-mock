/** Files, blobs and instances of classes. */
import type { Faker } from "@faker-js/faker";
import {
  contradiction,
  type Draw,
  drawFrom,
  impossible,
  type Leaf,
  LeafFailure,
  type LeafSchema,
  type Pipe,
  type PipeItem,
  readBounds,
} from "./leaf-pipe.ts";
import { referenceTime, YEAR } from "./leaf-number.ts";
import { characters, intBetween, pickOne, type Random } from "./random.ts";

const PROSE =
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod " +
  "tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim " +
  "veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea " +
  "commodo consequat. Duis aute irure dolor in reprehenderit in voluptate " +
  "velit esse cillum dolore eu fugiat nulla pariatur.\n";

/** Extensions that are not the subtype itself. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  "application/gzip": "gz",
  "application/javascript": "js",
  "application/msword": "doc",
  "application/octet-stream": "bin",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "audio/mpeg": "mp3",
  "image/jpeg": "jpg",
  "image/vnd.microsoft.icon": "ico",
  "text/calendar": "ics",
  "text/javascript": "js",
  "text/markdown": "md",
  "text/plain": "txt",
  "video/mpeg": "mpeg",
  "video/quicktime": "mov",
};

function extensionOf(type: string): string {
  const known = EXTENSIONS[type.toLowerCase()];
  if (known) return known;
  // `image/svg+xml` → svg, `application/x-tar` → tar.
  const subtype = type.split(/[/;]/)[1]?.split("+")[0]?.replace(/^x-/, "");
  return (
    subtype
      ?.split(".")
      .pop()
      ?.replace(/[^\w-]/g, "") || "bin"
  );
}

/** Largest content worth holding in memory for a mock. */
const LARGEST = 1 << 30;
const USUAL_SIZE: [min: number, max: number] = [64, 1024];

export function blobLeaf(pipe: Pipe, isFile: boolean): Leaf<Blob> {
  const { input } = pipe;
  let types: readonly string[] | null = null;
  for (const { type, requirement } of input) {
    if (type !== "mime_type") continue;
    const allowed = requirement as readonly string[];
    types = types ? types.filter((mime) => allowed.includes(mime)) : allowed;
  }
  types ??= ["text/plain"];
  if (types.length === 0) return impossible("no MIME type is allowed");
  const bounds = readBounds(input, ["size"]);
  const reason = contradiction(bounds, "size");
  if (reason) return impossible(reason);
  if (bounds.min > LARGEST) {
    return impossible(`contents of ${bounds.min} bytes are not supported`);
  }
  // A maximum only allows larger contents: they stay of the usual size.
  const { min } = bounds;
  const max = Math.min(bounds.max, Math.max(USUAL_SIZE[1], min + 64));
  const low = Math.min(max, Math.max(min, USUAL_SIZE[0]));
  const allowed = types;
  const draw: Draw<Blob> = (random, faker) => {
    const type = pickOne(random, allowed);
    const content = prose(random, intBetween(random, low, max));
    if (!isFile) return withType(new Blob([content], { type }), type);
    const name = faker.system.commonFileName(extensionOf(type));
    const lastModified = referenceTime(faker) - Math.floor(random() * YEAR);
    return withType(new File([content], name, { type, lastModified }), type);
  };
  const covered = [
    ...["blob", "file", "any", "unknown", "mime_type"],
    ...["size", "min_size", "max_size"],
  ];
  return pipe.within(new Set(covered))
    ? { proven: pipe.known, draw }
    : drawFrom(
        [() => ({ draw, live: true })],
        pipe,
        20,
        isFile ? "file" : "blob",
      );
}

function prose(random: Random, size: number): string {
  const from = intBetween(random, 0, PROSE.length - 1);
  return PROSE.repeat(Math.ceil((from + size) / PROSE.length)).slice(
    from,
    from + size,
  );
}

/**
 * Runtimes normalise the type they are given: they lower its case and Bun adds
 * a charset to textual ones, while `mimeType()` compares it as written.
 */
function withType<T extends Blob>(blob: T, type: string): T {
  if (blob.type !== type) {
    Object.defineProperty(blob, "type", { value: type, configurable: true });
  }
  return blob;
}

type Class = new (...args: never[]) => unknown;
type Build = (random: Random, faker: Faker, size: number) => unknown;

const word = (random: Random) =>
  characters(random, 8, "abcdefghijklmnopqrstuvwxyz");

/** How to build the usual classes, whose bare construction says little. */
const BUILDERS = new Map<unknown, Build>([
  [Object, (random) => ({ [word(random)]: word(random) })],
  [
    Array,
    (random, _, size) => Array.from({ length: size }, () => word(random)),
  ],
  [
    Map,
    (random, _, size) =>
      new Map(distinct(random, size).map((key, i) => [key, i])),
  ],
  [Set, (random, _, size) => new Set(distinct(random, size))],
  [RegExp, (random) => new RegExp(word(random))],
  [URL, (_, faker) => new URL(faker.internet.url())],
  [URLSearchParams, (random) => new URLSearchParams({ q: word(random) })],
  [Promise, () => Promise.resolve()],
  [Function, () => () => undefined],
  [ArrayBuffer, (_, __, size) => new ArrayBuffer(size)],
  [DataView, (_, __, size) => new DataView(new ArrayBuffer(size))],
]);

/** Words that differ, however many are asked for. */
const distinct = (random: Random, size: number) =>
  Array.from({ length: size }, (_, i) => `${word(random)}${i}`);

/** Classes built from a size, or from a message, as are those they extend. */
const TypedArray = Object.getPrototypeOf(Uint8Array) as Class;

const extendsClass = (candidate: Class, base: unknown) =>
  candidate === base ||
  (typeof base === "function" && candidate.prototype instanceof base);

function builderOf(target: Class): Build {
  const known = BUILDERS.get(target);
  if (known) return known;
  if (extendsClass(target, TypedArray)) {
    // `new Buffer(size)` is deprecated, and warns.
    const { alloc } = target as { alloc?: (size: number) => unknown };
    const create =
      typeof alloc === "function"
        ? (size: number) => alloc.call(target, size)
        : (size: number) => new target(size as never);
    return (random, _, size) => {
      const array = create(size) as Uint8Array;
      const wide =
        array instanceof BigInt64Array || array instanceof BigUint64Array;
      for (let i = 0; i < array.length; i++) {
        const byte = intBetween(random, 0, 127);
        (array as unknown as unknown[])[i] = wide ? BigInt(byte) : byte;
      }
      return array;
    };
  }
  if (extendsClass(target, Error)) {
    return (random) => new target(`Mock ${word(random)}` as never);
  }
  return () => new target();
}

export function instanceLeaf(schema: LeafSchema, pipe: Pipe): Leaf {
  const target = schema["class"] as Class;
  const name = target.name || "the class";
  const build = builderOf(target);
  const bounds = collectionBounds(pipe.input, 4, ["length", "size"]);
  const reason = contradiction(bounds, "size");
  if (reason) return impossible(reason);
  const low = bounds.min === 0 ? Math.min(1, bounds.max) : bounds.min;
  const draw: Draw<unknown> = (random, faker) => {
    let value: unknown;
    try {
      value = build(random, faker, intBetween(random, low, bounds.max));
    } catch (error) {
      throw new LeafFailure(
        `${name} cannot be built without arguments (${String(error)});` +
          " give the field a fake() or a resolve() hook",
      );
    }
    return value;
  };
  return pipe.within(new Set(["any", "unknown"]))
    ? { proven: pipe.known, draw }
    : drawFrom([() => ({ draw, live: true })], pipe, 20, `instance of ${name}`);
}

const COLLECTION_NOUNS = ["length", "size", "entries"];

/** Transformations of a collection that keep its number of items. */
const SAME_SIZE = new Set(["readonly", "brand", "flavor", "sort_items"]);

/**
 * Bounds of a collection (array length, set or map size, record entries), all
 * actions folded. `defaultMax` caps free growth only: a larger minimum extends
 * it, a larger maximum does not. When the actions contradict each other `max`
 * is less than `min`.
 */
export function collectionBounds(
  pipe: readonly PipeItem[],
  defaultMax: number,
  nouns: readonly string[] = COLLECTION_NOUNS,
): { min: number; max: number } {
  // What follows another transformation constrains its result.
  const end = pipe.findIndex(
    ({ kind, type }) => kind === "transformation" && !SAME_SIZE.has(type),
  );
  const items = end < 0 ? pipe : pipe.slice(0, end);
  const { min, max } = readBounds(items, nouns);
  return { min, max: Math.min(max, Math.max(min, defaultMax)) };
}
