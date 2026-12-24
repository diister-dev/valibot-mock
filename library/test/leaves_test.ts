/**
 * Scalar schemas: every drawn value is an input the schema accepts, whatever
 * the constraints of its pipe add up to, and a plan that calls itself proven
 * is one.
 */
import { test } from "node:test";
import { base, en, Faker } from "@faker-js/faker";
import * as v from "valibot";
import {
  assert,
  assertEquals,
  assertMatch,
  assertStringIncludes,
  assertThrows,
} from "./+assert.ts";
import { MockGenerationError } from "../src/errors.ts";
import {
  collectionBounds,
  compileLeaf,
  type LeafDefaults,
  type LeafSchema,
  type PipeItem,
} from "../src/leaves.ts";
import { createRandomizer } from "../src/random.ts";
import { layoutOf } from "../src/schema.ts";

const DEFAULTS: LeafDefaults = {
  defaultStringMaxLength: 20,
  maxRegexAttempts: 50,
  compileNested: () => () => ({ a: 1 }),
};
const REFERENCE = new Date("2025-01-01T00:00:00.000Z");

const faker = new Faker({
  locale: [en, base],
  randomizer: createRandomizer(),
});
faker.setDefaultRefDate(REFERENCE);

/** Schemas are built from parts here, which valibot's types do not follow. */
const pipe = v.pipe as unknown as (...items: unknown[]) => v.GenericSchema;
const text = (...items: unknown[]) => pipe(v.string(), ...items);
const number = (...items: unknown[]) => pipe(v.number(), ...items);
const bigint = (...items: unknown[]) => pipe(v.bigint(), ...items);
const date = (...items: unknown[]) => pipe(v.date(), ...items);
const day = (iso: string) => new Date(iso);

function planOf(schema: v.GenericSchema, defaults = DEFAULTS) {
  const { head, items } = layoutOf(schema);
  const plan = compileLeaf(head, items, defaults);
  assert(plan, `${head.type} is a scalar`);
  return plan;
}

const DRAWS = 40;

function drawMany(schema: v.GenericSchema, seed = 1): unknown[] {
  faker.seed(seed);
  const plan = planOf(schema);
  return Array.from({ length: DRAWS }, () => plan.draw(faker, "field", null));
}

const show = (value: unknown): string =>
  typeof value === "string" ? JSON.stringify(value) : String(value);

/** Draws, checks every value, and returns the distinct ones. */
function accepted(name: string, schema: v.GenericSchema): Set<unknown> {
  const values = drawMany(schema);
  for (const value of values) {
    const { success, issues } = v.safeParse(schema, value);
    assert(success, `${name}: ${show(value)}: ${issues?.[0].message}`);
  }
  return new Set(
    values.map((value) => (value instanceof Date ? value.getTime() : value)),
  );
}

/** Each schema with the fewest distinct values expected of its draws. */
type Matrix = Record<string, [schema: v.GenericSchema, distinct: number]>;

function testMatrix(title: string, matrix: Matrix, proven = true) {
  test(title, () => {
    for (const [name, [schema, distinct]] of Object.entries(matrix)) {
      const { size } = accepted(name, schema);
      assert(size >= distinct, `${name}: only ${size} distinct values`);
      assertEquals(planOf(schema).proven, proven, `${name}: proven`);
    }
  });
}

testMatrix("strings of every size", {
  string: [v.string(), 30],
  length: [text(v.length(5)), 30],
  "several bounds": [text(v.minLength(3), v.maxLength(9), v.minLength(8)), 30],
  "minimum above the default maximum": [text(v.minLength(50)), 30],
  "infinite maximum": [text(v.maxLength(Number.POSITIVE_INFINITY)), 30],
  nonEmpty: [text(v.nonEmpty(), v.maxLength(1)), 20],
  empty: [text(v.empty()), 1],
  notLength: [text(v.maxLength(2), v.notLength(1)), 5],
  bytes: [text(v.bytes(7)), 30],
  "min and max bytes": [text(v.minBytes(2), v.maxBytes(4)), 30],
  graphemes: [text(v.graphemes(4)), 30],
  words: [text(v.words("en", 3)), 30],
  "words within a length": [text(v.minWords("en", 4), v.maxLength(12)), 30],
  notWords: [text(v.notWords("en", 1), v.minLength(1)), 5],
  "many words": [text(v.words("en", 60)), 30],
  "words after a prefix": [
    text(v.minWords("en", 2), v.startsWith("Hello")),
    30,
  ],
  "words before a suffix": [text(v.words("en", 2), v.endsWith("!")), 30],
  "words around a text": [text(v.minWords("en", 2), v.includes("foo")), 30],
  "words and a regex": [text(v.minWords("en", 2), v.regex(/^[a-z ]+$/)), 30],
  "no length excluded": [text(v.notLength(Number.POSITIVE_INFINITY)), 25],
  "one grapheme of many characters": [
    text(v.startsWith("👨‍👩‍👧"), v.maxGraphemes(1)),
    1,
  ],
  value: [text(v.value("x")), 1],
  "values and notValue": [text(v.values(["a", "b", "c"]), v.notValue("b")), 2],
  notValues: [text(v.maxLength(1), v.notValues(["", "a"])), 15],
  "a nested pipe": [pipe(text(v.minLength(2)), v.maxLength(3)), 30],
  "a later schema": [text(v.string(), v.maxLength(3)), 15],
  picklist: [text(v.picklist(["a", "b"])), 2],
});

testMatrix("strings with fixed parts and patterns", {
  startsWith: [text(v.startsWith("usr_")), 25],
  "long startsWith": [text(v.startsWith("a-prefix-longer-than-20-")), 25],
  "everything at once": [
    text(
      v.startsWith("a-"),
      v.endsWith("-z"),
      v.includes("--m--"),
      v.length(16),
    ),
    30,
  ],
  "overlapping ends": [
    text(v.startsWith("ab"), v.endsWith("bc"), v.length(3)),
    1,
  ],
  excludes: [text(v.excludes("a"), v.excludes("foo"), v.excludes("@")), 25],
  regex: [text(v.regex(/^[A-Z]{3}-\d{4}$/)), 30],
  "two regexes": [
    text(v.regex(/^[a-z]+$/), v.regex(/^.{4,6}$/), v.excludes("e")),
    30,
  ],
  "a regex and bytes": [text(v.regex(/^[éè]+$/), v.bytes(8)), 5],
  minValue: [text(v.minValue("m")), 25],
  "minValue and maxValue": [text(v.minValue("b"), v.maxValue("c")), 2],
  "maxValue and endsWith": [text(v.maxValue("2025"), v.endsWith("z")), 20],
  "minValue of a number": [text(v.digits(), v.minValue(500)), 25],
});

testMatrix("named formats, alone and constrained", {
  email: [text(v.email()), 30],
  "short email": [text(v.email(), v.maxLength(12)), 30],
  "long email": [text(v.email(), v.minLength(60)), 30],
  "email of a domain": [text(v.email(), v.endsWith("@corp.com")), 30],
  "email matching a regex": [text(v.email(), v.regex(/@example\.org$/)), 30],
  "email starting with": [text(v.email(), v.startsWith("bob")), 20],
  rfcEmail: [text(v.rfcEmail()), 30],
  url: [text(v.url()), 30],
  "short url": [text(v.url(), v.maxLength(14)), 20],
  "long url": [text(v.url(), v.minLength(80)), 30],
  "url of a site": [text(v.url(), v.startsWith("https://github.com/")), 20],
  "url with a query": [text(v.url(), v.includes("?id=")), 20],
  "url matching a regex": [
    text(v.url(), v.regex(/^https:\/\/x\.com\/\d+$/)),
    20,
  ],
  domain: [text(v.domain(), v.maxLength(8)), 20],
  uuid: [text(v.uuid()), 30],
  "uuid of version 7": [text(v.uuid(), v.regex(/^.{14}7/)), 30],
  ip: [text(v.ip()), 30],
  ipv4: [text(v.ipv4()), 30],
  ipv6: [text(v.ipv6()), 30],
  "short ip": [text(v.ip(), v.maxLength(10)), 20],
  emoji: [text(v.emoji()), 15],
  "one emoji": [text(v.emoji(), v.graphemes(1)), 10],
  "emoji of odd length": [text(v.emoji(), v.length(5)), 20],
  "emoji of few bytes": [text(v.emoji(), v.maxBytes(3)), 5],
  base64: [text(v.base64(), v.minLength(8)), 30],
  digits: [text(v.digits(), v.length(6)), 30],
  hash: [text(v.hash(["md5", "sha1"])), 30],
  hexColor: [text(v.hexColor()), 30],
  mac: [text(v.mac()), 30],
  nanoid: [text(v.nanoid(), v.length(21)), 30],
  slug: [text(v.slug()), 30],
  ulid: [text(v.ulid()), 30],
});

testMatrix("checksummed numbers", {
  creditCard: [text(v.creditCard()), 30],
  "credit card of 16 digits": [
    text(v.creditCard(), v.length(16), v.startsWith("4")),
    30,
  ],
  "credit card with spaces": [text(v.creditCard(), v.regex(/^\d{4} /)), 30],
  "credit card with its end": [text(v.creditCard(), v.endsWith("1234")), 30],
  imei: [text(v.imei()), 30],
  "imei with dashes": [text(v.imei(), v.length(18)), 30],
  isbn: [text(v.isbn()), 30],
  isbn10: [text(v.isbn(), v.length(10)), 30],
  isbn13: [text(v.isbn(), v.length(13)), 30],
});

testMatrix("dates and times written as text", {
  isoDate: [text(v.isoDate()), 25],
  "isoDate from": [text(v.isoDate(), v.minValue("2030-01-01")), 25],
  "isoDate between": [
    text(v.isoDate(), v.minValue("2024-02-28"), v.maxValue("2024-03-01")),
    3,
  ],
  "isoDate of a year": [text(v.isoDate(), v.startsWith("1999-")), 25],
  isoDateTime: [text(v.isoDateTime()), 30],
  isoDateTimeSecond: [text(v.isoDateTimeSecond()), 30],
  "isoTime between": [
    text(v.isoTime(), v.minValue("09:00"), v.maxValue("17:30")),
    25,
  ],
  "isoTimeSecond after": [text(v.isoTimeSecond(), v.gtValue("23:59:50")), 5],
  isoTimestamp: [text(v.isoTimestamp()), 30],
  "isoTimestamp before": [
    text(v.isoTimestamp(), v.ltValue("2001-01-01T00:00:00.000Z")),
    30,
  ],
  "isoTimestamp without milliseconds": [
    text(v.isoTimestamp(), v.length(20)),
    30,
  ],
  "a single isoTimestamp": [
    text(
      v.isoTimestamp(),
      v.minValue("2020-01-01T00:00:00Z"),
      v.maxValue("2020-01-01T00:00:00Z"),
    ),
    1,
  ],
  "isoWeek between": [
    text(v.isoWeek(), v.minValue("2024-W10"), v.ltValue("2024-W12")),
    2,
  ],
});

testMatrix("strings that are transformed", {
  "trim then bounds": [text(v.trim(), v.minLength(1), v.maxLength(9)), 30],
  "lower case then a prefix": [
    text(v.toLowerCase(), v.startsWith("abc"), v.minLength(6)),
    25,
  ],
  "upper case then a regex": [text(v.toUpperCase(), v.regex(/^[A-Z]{3}$/)), 30],
  "case known on both sides": [
    text(v.regex(/^[A-Z]{3}$/), v.toLowerCase(), v.regex(/^[a-z]{3}$/)),
    30,
  ],
  "kebab case": [text(v.minLength(4), v.toKebabCase(), v.slug()), 30],
  "pascal case": [text(v.toPascalCase(), v.regex(/^[A-Z]/)), 10],
  toNumber: [text(v.toNumber(), v.minValue(5), v.maxValue(10)), 30],
  "digits to an integer": [
    text(v.digits(), v.toNumber(), v.integer(), v.minValue(100)),
    30,
  ],
  "padded digits": [
    text(v.length(4), v.digits(), v.toNumber(), v.maxValue(50)),
    20,
  ],
  "transform(Number)": [text(v.transform(Number), v.number()), 30],
  toBigint: [text(v.toBigint(), v.minValue(10n)), 30],
  toDate: [text(v.toDate(), v.minValue(day("2030-01-01"))), 30],
  "isoDate to a date": [
    text(
      v.isoDate(),
      v.toDate(),
      v.minValue(day("2020-01-01")),
      v.maxValue(day("2020-02-01")),
    ),
    15,
  ],
  "toBoolean then true": [text(v.toBoolean(), v.literal(true)), 25],
  "toBoolean then false": [text(v.toBoolean(), v.literal(false)), 1],
  parseBoolean: [text(v.parseBoolean()), 8],
  "parseBoolean, configured": [
    text(v.parseBoolean({ truthy: ["Oui"], falsy: ["Non"] })),
    2,
  ],
  "parseBoolean then true": [text(v.parseBoolean(), v.value(true)), 4],
  parseJson: [text(v.parseJson()), 30],
  "parseJson then a number": [
    text(v.parseJson(), v.number(), v.minValue(3)),
    30,
  ],
});

testMatrix("numbers", {
  number: [v.number(), 30],
  integer: [number(v.integer()), 30],
  "bounds beyond the defaults": [number(v.minValue(5000)), 30],
  "bounds below the defaults": [number(v.maxValue(-5000)), 30],
  "excluded bounds": [number(v.integer(), v.gtValue(1), v.ltValue(4)), 2],
  "neighbouring doubles": [number(v.gtValue(0), v.ltValue(1.5e-323)), 2],
  "infinite bounds": [
    number(v.minValue(Number.NEGATIVE_INFINITY), v.finite()),
    30,
  ],
  "widest range": [number(v.minValue(-1.7e308), v.maxValue(1.7e308)), 30],
  "widest range of integers": [
    number(v.integer(), v.minValue(-1.7e308), v.maxValue(1.7e308)),
    30,
  ],
  safeInteger: [number(v.safeInteger(), v.maxValue(1e300)), 30],
  "unsafe integers": [
    number(v.integer(), v.minValue(1e17), v.maxValue(1e20)),
    30,
  ],
  multipleOf: [number(v.multipleOf(5)), 30],
  "a large multipleOf": [number(v.multipleOf(5000)), 10],
  "several multipleOf": [
    number(v.multipleOf(4), v.multipleOf(6), v.minValue(1), v.maxValue(40)),
    3,
  ],
  "a multipleOf no double equals": [number(v.multipleOf(0.1)), 10],
  "a fractional multipleOf and integer": [
    number(v.multipleOf(0.25), v.integer()),
    30,
  ],
  values: [number(v.values([1, 2, 3]), v.notValue(2)), 2],
  notValues: [
    number(v.integer(), v.minValue(1), v.maxValue(99), v.notValues([1, 2, 3])),
    20,
  ],
  "a clamped value": [number(v.toMinValue(5), v.toMaxValue(9)), 30],
  "clamped the wrong way around": [
    number(v.toMinValue(5), v.toMaxValue(3)),
    30,
  ],
  "to a bigint": [number(v.toBigint(), v.minValue(3n)), 30],
  "to a date": [number(v.toDate(), v.minValue(day("2030-01-01"))), 30],
  "to a string": [number(v.toString(), v.minLength(3)), 30],
});

testMatrix("numbers written as text or spaced by their precision", {
  "digits of a number": [number(v.toString(), v.digits()), 30],
  "so many digits": [number(v.toString(), v.digits(), v.length(4)), 30],
  "digits of a bigint": [bigint(v.toString(), v.digits()), 30],
  "multiples doubles skip": [
    number(v.multipleOf(3), v.minValue(1e18), v.maxValue(1e18 + 4000)),
    5,
  ],
});

testMatrix("bigints", {
  bigint: [v.bigint(), 30],
  "beyond doubles": [bigint(v.minValue(10n ** 30n)), 30],
  "a narrow range beyond doubles": [
    bigint(v.minValue(10n ** 20n), v.maxValue(10n ** 20n + 2n)),
    3,
  ],
  "a wide range": [bigint(v.minValue(0n), v.maxValue(10n ** 40n)), 30],
  "excluded bounds": [bigint(v.gtValue(1n), v.ltValue(4n)), 2],
  "negative multiples": [bigint(v.multipleOf(7n), v.maxValue(-3n)), 20],
  notValue: [bigint(v.minValue(0n), v.maxValue(1n), v.notValue(0n)), 1],
});

testMatrix("dates", {
  date: [v.date(), 30],
  from: [date(v.minValue(day("2030-01-01"))), 30],
  between: [
    date(v.minValue(day("2020-01-01")), v.maxValue(day("2020-01-02"))),
    30,
  ],
  "excluded bounds": [
    date(v.gtValue(new Date(1000)), v.ltValue(new Date(1003))),
    2,
  ],
  values: [date(v.values([day("2020-01-01"), day("2021-01-01")])), 2],
  "to a number": [date(v.toNumber(), v.minValue(1e12)), 30],
});

/** What TypeScript compiles `enum Level { Low, High }` to. */
const Level = { Low: 0, High: 1, 0: "Low", 1: "High" } as const;
class Point {
  x = 1;
}

testMatrix("closed and opaque types", {
  boolean: [v.boolean(), 2],
  "boolean of one value": [pipe(v.boolean(), v.value(true)), 1],
  literal: [v.literal("a"), 1],
  picklist: [v.picklist(["a", "b", "c"]), 3],
  "narrowed picklist": [pipe(v.picklist(["a", "b", "c"]), v.notValue("a")), 2],
  "numeric enum": [v.enum(Level), 2],
  null: [v.null(), 1],
  undefined: [v.undefined(), 1],
  void: [v.void(), 1],
  nan: [v.nan(), 1],
  symbol: [v.symbol(), 30],
  any: [v.any(), 20],
  "unknown then string": [pipe(v.unknown(), v.string(), v.email()), 30],
  "unknown then number": [pipe(v.unknown(), v.number(), v.integer()), 30],
  "any with bounds": [pipe(v.any(), v.minValue(3), v.maxValue(4)), 30],
  "unknown to a number": [
    pipe(v.unknown(), v.toNumber(), v.integer(), v.minValue(1)),
    30,
  ],
  "unknown through Number": [
    pipe(v.unknown(), v.transform(Number), v.number(), v.minValue(10)),
    30,
  ],
  "unknown to a date": [pipe(v.unknown(), v.toDate()), 30],
  "unknown to a bigint": [pipe(v.unknown(), v.toBigint()), 30],
  "unknown to a boolean": [pipe(v.unknown(), v.parseBoolean()), 6],
  "unknown to an email": [
    pipe(v.unknown(), v.transform(String), v.email()),
    30,
  ],
  function: [v.function(), 30],
  promise: [v.promise(), 30],
  Date: [v.instance(Date), 30],
  Map: [v.instance(Map), 30],
  Set: [v.instance(Set), 30],
  URL: [v.instance(URL), 30],
  RegExp: [v.instance(RegExp), 30],
  TypeError: [v.instance(TypeError), 30],
  Uint8Array: [v.instance(Uint8Array), 30],
  BigInt64Array: [v.instance(BigInt64Array), 30],
  "a class of the caller": [v.instance(Point), 30],
});

testMatrix(
  "a pipe only the parse can judge is not called proven",
  {
    check: [text(v.check(() => true)), 20],
    rawCheck: [text(v.rawCheck(() => {})), 20],
    transform: [text(v.transform((value: string) => value.length)), 20],
    custom: [v.custom((value) => typeof value === "number"), 20],
    "custom written for strings": [
      v.custom((value) => (value as string).startsWith("a")),
      1,
    ],
    "a class with a check": [
      pipe(
        v.instance(Map),
        v.check(() => true),
      ),
      30,
    ],
  },
  false,
);

test("a regex that remembers where it stopped is left to the parse", () => {
  const plan = planOf(text(v.regex(/^\d{3}$/g)));
  assertMatch(String(plan.draw(faker, "", null)), /^\d{3}$/);
  assertEquals(plan.proven, false);
});

test("a function followed by a schema is a hint, not a certainty", () => {
  const schema = text(
    v.transform((value: string) => new Date(value)),
    v.date(),
  );
  const parsed = drawMany(schema).filter((value) => v.is(schema, value));
  assert(parsed.length > DRAWS / 2, `${parsed.length} valid draws`);
  assertEquals(planOf(schema).proven, false);
});

test("a string parsed into a container holds what the caller draws", () => {
  const plan = planOf(text(v.parseJson(), v.object({ a: v.number() })));
  assertEquals(plan.draw(faker, "", null), '{"a":1}');
  assertEquals(plan.proven, false);
});

test("a type that is not a scalar has no leaf", () => {
  for (const schema of [
    v.object({}),
    v.array(v.string()),
    v.nullable(v.any()),
  ]) {
    assertEquals(
      compileLeaf(schema as unknown as LeafSchema, [], DEFAULTS),
      null,
    );
  }
});

test("constraints no value satisfies throw when drawn, with the path", () => {
  const impossible: Record<string, v.GenericSchema> = {
    never: v.never(),
    "empty picklist": v.picklist([]),
    lengths: text(v.minLength(5), v.maxLength(2)),
    prefixes: text(v.startsWith("a"), v.startsWith("b")),
    values: text(v.value("abc"), v.maxLength(2)),
    regex: text(v.ulid(), v.maxLength(10)),
    isoDate: text(v.isoDate(), v.minValue("2025"), v.maxValue("2024")),
    numbers: number(v.minValue(5), v.maxValue(2)),
    integers: number(v.integer(), v.gtValue(1), v.ltValue(2)),
    infinity: number(v.minValue(Number.POSITIVE_INFINITY)),
    "NaN bound": number(v.minValue(Number.NaN)),
    multiples: number(v.multipleOf(0)),
    bigints: bigint(v.gtValue(1n), v.ltValue(2n)),
    dates: date(v.minValue(day("2025-01-01")), v.maxValue(day("2024-01-01"))),
    "invalid date": date(v.minValue(new Date(Number.NaN))),
    literal: pipe(v.literal("a"), v.notValue("a")),
    "literal NaN": v.literal(Number.NaN),
    bytes: text(v.bytes(3), v.length(4)),
    sizes: pipe(v.blob(), v.minSize(3), v.maxSize(2)),
    types: pipe(v.file(), v.mimeType(["image/png"]), v.mimeType(["a/b"])),
    parsed: text(v.toNumber(), v.minValue(5), v.maxValue(2)),
  };
  for (const [name, schema] of Object.entries(impossible)) {
    const plan = planOf(schema);
    const error = assertThrows(
      () => plan.draw(faker, "a.b", null),
      MockGenerationError,
      '"a.b"',
      name,
    );
    assertEquals(error.path, "a.b");
  }
});

test("a multiple no double holds is explained", () => {
  const schema = number(v.multipleOf(0.01), v.minValue(3), v.maxValue(5));
  assertThrows(
    () => planOf(schema).draw(faker, "price", null),
    MockGenerationError,
    "no exact multiple of 0.01 lies between 3 and 5",
  );
});

test("formats stay realistic when constraints leave room for it", () => {
  const site = "[a-z]+(-[a-z]+)*\\.[a-z]{2,}";
  const realistic: [v.GenericSchema, RegExp][] = [
    [text(v.url(), v.startsWith("https://")), RegExp(`^https://${site}/?$`)],
    [text(v.url(), v.regex(/^https:\/\//)), RegExp(`^https://${site}/?$`)],
    [text(v.url(), v.startsWith("http://")), RegExp(`^http://${site}$`)],
    [text(v.url(), v.endsWith(".pdf")), RegExp(`^https://${site}/\\w+\\.pdf$`)],
    [text(v.url(), v.includes("/api/")), RegExp(`^https://${site}/api/\\w+$`)],
    [text(v.url(), v.endsWith(".com")), /^https:\/\/[a-z-]+\.com$/],
    [text(v.url(), v.startsWith("https:")), RegExp(`^https://${site}/?$`)],
    [text(v.url(), v.includes("https")), RegExp(`^https://${site}/?$`)],
    [text(v.url(), v.regex(/\.com/)), /^https:\/\/[a-z-]+\.com\/?$/],
    [text(v.url(), v.includes("github.com")), /^https:\/\/github\.com\/\w+$/],
    [text(v.domain(), v.endsWith(".fr")), /^[a-z-]+\.fr$/],
    [text(v.email(), v.startsWith("bob")), /^bob\.\w+(\.\w+)?@\w+\.com$/],
    [text(v.email(), v.endsWith(".fr")), /@(gmail|yahoo|hotmail)\.fr$/],
    [text(v.email(), v.regex(/^[a-z\d._]+@/)), /@(gmail|yahoo|hotmail)\.com$/],
    [text(v.email(), v.maxLength(18)), /^.{4,}@.{5,}$/],
  ];
  for (const [schema, expected] of realistic) {
    for (const value of accepted(String(expected), schema)) {
      assertMatch(String(value), expected);
    }
  }
});

test("the url of a site gets a path of its own", () => {
  const site = /^https:\/\/(?:www\.)?(?:youtube\.com|youtu\.be)\//;
  const urls = accepted("video", text(v.url(), v.regex(site)));
  assert(urls.size > 20, `${urls.size} urls`);
});

test("what follows a transform tells what to draw before it", () => {
  const phone = text(
    v.transform((value) => String(value).trim()),
    v.regex(/^\+\d{8,12}$/),
  );
  const fit = drawMany(phone).filter((value) => v.is(phone, value));
  assert(fit.length > DRAWS / 2, `${fit.length} fit`);
});

test("a date with a given end is a recent one", () => {
  for (const value of drawMany(text(v.isoDate(), v.endsWith("-01")))) {
    assertMatch(String(value), /^202\d-\d\d-01$/);
  }
});

test("a date finds the years a pattern asks for, far from now", () => {
  const born = text(v.isoDate(), v.regex(/^19[5-9]\d-/));
  const dates = accepted("birth date", born);
  assert(dates.size > 25, `${dates.size} dates`);
  for (const value of dates) {
    // `1973-04-31` matches the format, but is no date.
    assertEquals(day(`${value}T00:00:00Z`).toISOString().slice(0, 10), value);
  }
});

test("a reference date at the edge of what is written gives valid values", () => {
  const distant = new Faker({ locale: [en, base] });
  const schemas = [
    v.date(),
    v.file(),
    v.instance(Date),
    text(v.isoDate()),
    text(v.isoWeek()),
    text(v.isoDateTime()),
    text(v.isoTimestamp()),
  ];
  for (const time of [8.64e15, 2.7e14, -7.8e13, -8.64e15]) {
    distant.setDefaultRefDate(new Date(time));
    for (const schema of schemas) {
      const plan = planOf(schema);
      for (let i = 0; i < 10; i++) {
        const value = plan.draw(distant, "", null);
        assert(v.is(schema, value), `${time}: ${show(value)}`);
        if (value instanceof File) assert(!Number.isNaN(value.lastModified));
      }
    }
  }
});

test("a failed pattern is named, and so are the attempts", () => {
  const plan = planOf(
    text(v.regex(/^([a-c])\1{30}$/), v.regex(/^(?!a)[ab]+$/), v.notValue("b")),
  );
  const outcome = () => plan.draw(faker, "code", null);
  const unreachable = planOf(text(v.regex(/^(?=a)b$/)));
  assertMatch(String(outcome()), /^b{31}$/);
  const error = assertThrows(
    () => unreachable.draw(faker, "code", null),
    MockGenerationError,
    "/^(?=a)b$/",
  );
  assertEquals(error.pattern, "/^(?=a)b$/");
});

test("errors of a class or a hook are reported with the path and the cause", () => {
  class Demanding {
    constructor(options: { name: string }) {
      options.name.trim();
    }
  }
  const error = assertThrows(
    () => planOf(v.instance(Demanding)).draw(faker, "a", null),
    MockGenerationError,
    "Demanding",
  );
  assertStringIncludes(error.message, "fake()");
  const boom = new Error("boom");
  const failing = () => {
    throw boom;
  };
  const wrapped = assertThrows(
    () => planOf(v.string()).draw(faker, "a", failing),
    MockGenerationError,
    "boom",
  );
  assertEquals(wrapped.cause, boom);
});

test("the name of the field speaks when only lengths are set", () => {
  const semantic = () => "Ada Lovelace";
  const draw = (schema: v.GenericSchema, generate: () => string = semantic) =>
    planOf(schema).draw(faker, "name", generate);
  assertEquals(draw(v.string()), "Ada Lovelace");
  assertEquals(draw(text(v.trim(), v.maxLength(12))), "Ada Lovelace");
  assertEquals(draw(text(v.check(() => true))), "Ada Lovelace");
  // Longer than the default maximum, which only bounds noise.
  assertEquals(
    draw(v.string(), () => "a".repeat(40)),
    "a".repeat(40),
  );
  const refused = [
    draw(text(v.maxLength(5))),
    draw(text(v.regex(/^\d{4}$/))),
    draw(text(v.regex(/^\d{4}$/g))),
    draw(text(v.email())),
    draw(text(v.startsWith("A"))),
    draw(text(v.toNumber())),
    draw(v.string(), (() => 12) as unknown as () => string),
  ];
  for (const value of refused) {
    assert(typeof value === "string" && value !== "Ada Lovelace", show(value));
  }
});

test("the default maximum caps free growth and nothing else", () => {
  const longest = (schema: v.GenericSchema) =>
    Math.max(...drawMany(schema).map((value) => String(value).length));
  assertEquals(longest(v.string()), 20);
  assertEquals(longest(text(v.maxLength(500))), 20);
  assertEquals(longest(text(v.minLength(30))), 30);
});

test("dates relate to the reference date of the faker", () => {
  const values = [
    ...drawMany(v.date()),
    ...drawMany(v.instance(Date)),
    ...drawMany(text(v.isoTimestamp())).map((value) => day(String(value))),
    ...drawMany(v.file()).map(
      (value) => new Date((value as File).lastModified),
    ),
  ] as Date[];
  for (const value of values) {
    const age = REFERENCE.getTime() - value.getTime();
    assert(age >= 0 && age <= 366 * 86_400_000, value.toISOString());
  }
});

test("files and blobs have the size, type and name asked for", () => {
  accepted("file", v.file());
  const image = pipe(
    v.file(),
    v.mimeType(["image/jpeg", "image/png"]),
    v.maxSize(10),
  );
  const extensions = new Set<string>();
  for (const value of drawMany(image) as File[]) {
    assert(v.is(image, value), `${value.type} of ${value.size} bytes`);
    const extension = value.name.split(".").pop()!;
    assertEquals(
      value.type,
      { jpg: "image/jpeg", png: "image/png" }[extension],
    );
    extensions.add(extension);
  }
  assertEquals(extensions.size, 2);
  const exact = pipe(v.blob(), v.size(1234), v.mimeType(["text/plain"]));
  for (const value of drawMany(exact) as Blob[]) assert(v.is(exact, value));
  const odd = pipe(v.blob(), v.maxSize(2), v.notSize(1));
  for (const value of drawMany(odd) as Blob[]) assert(v.is(odd, value));
  assert(planOf(image).proven && planOf(exact).proven && planOf(odd).proven);
});

test("a seed gives the same values again, across plans", () => {
  const schemas = [
    v.string(),
    text(v.email()),
    text(v.creditCard()),
    text(v.regex(/^[a-z]+\d$/), v.maxLength(9)),
    text(v.isoDate()),
    v.number(),
    v.bigint(),
    v.date(),
    v.any(),
  ];
  for (const schema of schemas) {
    assertEquals(drawMany(schema, 7), drawMany(schema, 7));
  }
  // Shared by every runtime the suite runs on.
  assertEquals(drawMany(v.string(), 7).slice(0, 3), [
    "7u",
    "y00RIDhoD",
    "l2j4vKNXs4z",
  ]);
  assertEquals(drawMany(number(v.integer()), 7).slice(0, 3), [-848, 560, -123]);
});

test("collection bounds fold every action and cap free growth", () => {
  const bounds = (...items: unknown[]) =>
    collectionBounds(items as PipeItem[], 10);
  assertEquals(bounds(), { min: 0, max: 10 });
  assertEquals(bounds(v.minLength(2), v.minLength(4)), { min: 4, max: 10 });
  assertEquals(bounds(v.minLength(15)), { min: 15, max: 15 });
  assertEquals(bounds(v.minLength(2), v.maxLength(500)), { min: 2, max: 10 });
  assertEquals(bounds(v.maxLength(3), v.nonEmpty()), { min: 1, max: 3 });
  assertEquals(bounds(v.length(12)), { min: 12, max: 12 });
  assertEquals(bounds(v.size(3)), { min: 3, max: 3 });
  assertEquals(bounds(v.minEntries(2), v.maxEntries(3)), { min: 2, max: 3 });
  assertEquals(bounds(v.notLength(0), v.maxLength(2)), { min: 1, max: 2 });
  assertEquals(bounds(v.maxLength(Number.POSITIVE_INFINITY)), {
    min: 0,
    max: 10,
  });
  assertEquals(bounds(v.minLength(5), v.maxLength(2)), { min: 5, max: 2 });
  assertEquals(bounds(v.notLength(Number.POSITIVE_INFINITY)), {
    min: 0,
    max: 10,
  });
  // These leave the length as it is.
  const same = [v.mapItems(String), v.sortItems(), v.readonly(), v.brand("a")];
  assertEquals(bounds(...same, v.length(60)), { min: 60, max: 60 });
  assertEquals(
    bounds(
      v.guard((value): value is string[] => Array.isArray(value)),
      v.length(60),
    ),
    { min: 60, max: 60 },
  );
  // What follows a transformation constrains its result.
  assertEquals(bounds(v.transform(Object.keys), v.minLength(3)), {
    min: 0,
    max: 10,
  });
});
