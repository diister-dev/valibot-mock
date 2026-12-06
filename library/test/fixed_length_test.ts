/**
 * `v.length(n)` fixes a length: it is both a minimum and a maximum. The
 * generator read only `min_length` and `max_length`, and the default string
 * cap (20) cut below any declared minimum, so a 43-character digest or a
 * 36-character id could never be drawn — every attempt failed validation.
 */
import { test } from "node:test";
import { assertEquals } from "./+assert.ts";
import * as v from "valibot";
import { createMockGenerator } from "../mod.ts";

test("string: v.length() beyond the default cap is drawn at that length", () => {
  const schema = v.object({ sha256: v.pipe(v.string(), v.length(43)) });
  for (let seed = 0; seed < 20; seed++) {
    const doc = createMockGenerator(schema, { faker: { seed } }).generate();
    assertEquals(doc.sha256.length, 43);
  }
});

test("string: v.length() below the default cap is drawn at that length", () => {
  const schema = v.pipe(v.string(), v.length(5));
  for (let seed = 0; seed < 20; seed++) {
    assertEquals(
      createMockGenerator(schema, { faker: { seed } }).generate().length,
      5,
    );
  }
});

test("string: a minLength above the default cap is honoured", () => {
  const schema = v.pipe(v.string(), v.minLength(64));
  const value = createMockGenerator(schema, { faker: { seed: 1 } }).generate();
  assertEquals(value.length >= 64, true);
});

test("string: v.length() with a regex draws from the regex at that length", () => {
  const schema = v.pipe(v.string(), v.length(64), v.regex(/^[0-9a-f]+$/));
  const value = createMockGenerator(schema, { faker: { seed: 2 } }).generate();
  assertEquals(value.length, 64);
  assertEquals(/^[0-9a-f]+$/.test(value), true);
});

test("array: v.length() is drawn at that length", () => {
  const schema = v.pipe(v.array(v.number()), v.length(12));
  for (let seed = 0; seed < 10; seed++) {
    assertEquals(
      createMockGenerator(schema, { faker: { seed } }).generate().length,
      12,
    );
  }
});
