/**
 * Every failure is a `MockGenerationError` that names the node, nothing is
 * printed, and a failure costs one round of attempts whatever its depth.
 */
import { test } from "node:test";
import * as v from "valibot";
import {
  createMockGenerator,
  fake,
  MockGenerationError,
  type MockGeneratorOptions,
  SKIP,
} from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./+assert.ts";

const boom = () => {
  throw new Error("boom");
};

interface Failure {
  schema: unknown;
  /** Of the field `a` the schema is put in, unless told otherwise. */
  path?: string;
  message: string;
  cause?: string;
  options?: MockGeneratorOptions;
}

const FAILURES: Record<string, Failure> = {
  never: {
    schema: v.never(),
    message:
      'Cannot generate a value at "a" (schema type "never"): it accepts no value',
  },
  "custom schema with a message": {
    schema: v.custom(() => false, "expected a duck"),
    message: "its check refuses every value tried: expected a duck; give",
  },
  "missing schema": { schema: undefined, message: "expected a schema" },
  "unknown type": {
    schema: { ...v.string(), type: "surprise" },
    message: "not supported",
  },
  "unknown type behind an optional": {
    schema: v.nonOptional(
      v.optional({ ...v.string(), type: "surprise" } as never),
    ),
    message: "not supported",
  },
  "async schema": {
    schema: v.pipeAsync(
      v.string(),
      v.checkAsync(async () => true),
    ),
    message: "async schemas are not supported",
  },
  "empty union": { schema: v.union([]), message: "no option" },
  "empty intersection": { schema: v.intersect([]), message: "no option" },
  "empty picklist": { schema: v.picklist([]), message: "no option" },
  "union without a possible option": {
    schema: v.union([v.never(), v.picklist([])]),
    message: "none of its 2 options",
    cause:
      'Cannot generate a value at "a" (schema type "picklist"): it has no option',
  },
  "refused empty value": {
    schema: v.nonNullable(v.null()),
    message: "only empty values",
  },
  "contradictory sizes": {
    schema: v.pipe(v.array(v.number()), v.minLength(3), v.maxLength(1)),
    message: "at least 3 and at most 1",
  },
  "contradictory numbers": {
    schema: v.pipe(v.number(), v.minValue(5), v.maxValue(1)),
    message: "5",
  },
  "impossible items": {
    schema: v.pipe(v.array(v.never()), v.minLength(1)),
    path: "a.0",
    message: "never",
  },
  "check that always fails": {
    schema: v.pipe(
      v.string(),
      v.check(() => false, "refused"),
    ),
    message:
      'Cannot generate a value at "a" (schema type "string"): no valid value ' +
      "was found in 100 attempts: refused; give the field a fake()",
  },
  "check that throws": {
    schema: v.pipe(v.string(), v.check(boom)),
    message: "a check or a transformation threw: boom;",
    cause: "boom",
  },
  "transformation that throws": {
    schema: v.pipe(v.object({}), v.transform(boom)),
    message: "boom",
    cause: "boom",
  },
  "fake() that throws": {
    schema: v.pipe(v.string(), fake(boom)),
    message: "fake() threw",
    cause: "boom",
  },
  "fake() that throws behind an optional": {
    schema: v.nonOptional(v.optional(v.pipe(v.string(), fake(boom)))),
    message: "fake() threw",
    cause: "boom",
  },
  "fake() without a valid value": {
    schema: v.pipe(
      v.string(),
      v.minLength(3, "too short"),
      fake(() => "x"),
    ),
    message: "too short",
  },
  "fake() with an output": {
    schema: v.pipe(
      v.string(),
      v.isoDate(),
      v.transform((text) => new Date(text)),
      fake(() => new Date()),
    ),
    message: "it returns the input of the schema, before any transformation",
  },
  "fake() returning a promise": {
    schema: v.pipe(
      v.string(),
      fake(async () => "x"),
    ),
    message: "no valid value in 100 attempts",
  },
  "resolve() with an invalid value": {
    schema: v.string(),
    message: 'resolve() returned an invalid value at path "a"',
    options: { resolve: ({ path }) => (path === "a" ? 1 : SKIP) },
  },
  "resolve() without an answer": {
    schema: v.string(),
    message: "return SKIP to leave a node to the generator",
    options: {
      resolve: ({ path }) => (path === "a" ? undefined : SKIP),
    },
  },
  "resolve() that throws": {
    schema: v.string(),
    message: "resolve() threw",
    cause: "boom",
    options: { resolve: ({ path }) => (path === "a" ? boom() : SKIP) },
  },
  "semantic generator without a value": {
    schema: v.string(),
    message: 'the semantic generator "a" returned undefined',
    cause:
      'the semantic generator "a" returned undefined instead of a string, ' +
      "a number, a bigint, a boolean or a valid date",
    options: { semantics: { a: (() => undefined) as never } },
  },
};

test("what is not a function is refused as a generator at once", () => {
  assertThrows(
    () => fake("x" as never),
    TypeError,
    "fake() expects a function that returns a value, received string",
  );
  assertThrows(
    () =>
      createMockGenerator(v.string(), { semantics: { city: "Lyon" as never } }),
    TypeError,
    'Invalid option "semantics": expected a function for "city", received string',
  );
  for (const [name, options] of [
    ["semantics", { semantics: true }],
    ["resolve", { resolve: 3 }],
  ] as [string, never][]) {
    assertThrows(
      () => createMockGenerator(v.string(), options),
      TypeError,
      `Invalid option "${name}": expected`,
    );
  }
});

function generatorOf({ schema, options }: Failure) {
  return createMockGenerator(v.object({ a: schema as v.GenericSchema }), {
    faker: { seed: 1 },
    ...options,
  });
}

for (const [name, failure] of Object.entries(FAILURES)) {
  test(`fails with the node and the reason: ${name}`, () => {
    const error = assertThrows(
      () => generatorOf(failure).generate(),
      MockGenerationError,
      failure.message,
    );
    assertEquals(error.name, "MockGenerationError");
    assertEquals(error.path, failure.path ?? "a");
    assertEquals(
      (error.cause as Error | undefined)?.message,
      failure.cause as string,
    );
  });
}

test("a hook that fails is reported by a schema with another way out", () => {
  const schema = v.object({
    a: v.optional(v.union([v.pipe(v.string(), fake(boom)), v.number()])),
  });
  const generator = createMockGenerator(schema, { faker: { seed: 1 } });
  assertThrows(() => generator.generateMany(50), MockGenerationError, "boom");
});

test("a generator is usable again after a failure", () => {
  let fail = false;
  const generator = createMockGenerator(
    v.object({ a: v.array(v.object({ b: v.string() })) }),
    {
      faker: { seed: 1 },
      resolve: ({ path }) => (fail && path.endsWith("b") ? boom() : SKIP),
    },
  );
  generator.generateMany(3);
  fail = true;
  assertThrows(() => generator.generateMany(10), MockGenerationError);
  fail = false;
  assertEquals(generator.generateMany(3).length, 3);
});

test("a deep failure is tried once per attempt, not once per level", () => {
  let calls = 0;
  let schema: v.GenericSchema = v.pipe(
    v.string(),
    v.check(() => {
      calls++;
      return false;
    }),
  );
  for (let depth = 0; depth < 6; depth++) {
    schema = v.pipe(
      v.object({ x: schema }),
      v.check(() => true),
    );
  }
  assertThrows(
    () => createMockGenerator(schema).generate(),
    MockGenerationError,
  );
  assertEquals(calls, 100);
});

test("nested non_* wrappers do not multiply their attempts", () => {
  let schema: v.GenericSchema = v.null();
  for (let depth = 0; depth < 20; depth++) {
    schema = v.nonNullable(v.nullable(schema));
  }
  const started = Date.now();
  assertThrows(
    () => createMockGenerator(schema).generate(),
    MockGenerationError,
  );
  assert(Date.now() - started < 1000);
});

test("nested checks that rarely pass end in a bounded time", () => {
  let passes = 0;
  let schema: v.GenericSchema = v.number();
  for (let depth = 0; depth < 6; depth++) {
    schema = v.pipe(
      v.object({ x: schema }),
      // 1 out of 50: the attempts of each level multiply those of the next.
      v.check(() => ++passes % 50 === 0),
    );
  }
  const started = Date.now();
  try {
    createMockGenerator(schema, { faker: { seed: 1 } }).generate();
  } catch (error) {
    assert(error instanceof MockGenerationError);
  }
  assert(Date.now() - started < 10_000, `${Date.now() - started} ms`);
});

test("no failure prints anything", () => {
  const original = { ...console };
  const printed: unknown[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    console[method] = (...args: unknown[]) => printed.push(args);
  }
  try {
    for (const failure of Object.values(FAILURES)) {
      assertThrows(() => generatorOf(failure).generate());
    }
  } finally {
    Object.assign(console, original);
  }
  assertEquals(printed, []);
});

test("a branch that is hard to draw does not vanish over time", () => {
  // One string in 50 suits: 50 attempts fail about once in 3 times.
  const rare = v.pipe(
    v.string(),
    v.check((text) => {
      let hash = 7;
      for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) % 9973;
      return hash % 50 === 0;
    }),
  );
  const generator = createMockGenerator(
    v.object({ one: v.optional(rare), many: v.array(rare) }),
    { faker: { seed: 1 }, maxAttempts: 50 },
  );
  generator.generateMany(1000);
  const later = generator.generateMany(200);
  const present = later.filter((value) => "one" in value).length;
  assert(present > 20, `${present} of 200`);
  const filled = later.filter((value) => value.many.length > 0).length;
  assert(filled > 20, `${filled} of 200`);
});

test("an intersection reports its own failure, not one of another node", () => {
  const never = (key: string) =>
    v.object({
      k: v.string(),
      [key]: v.pipe(
        v.string(),
        v.check(() => false),
      ),
    });
  const generator = createMockGenerator(
    v.object({
      other: v.optional(never("z")),
      both: v.intersect([
        v.union([never("x"), never("y")]),
        v.object({ q: v.string() }),
      ]),
    }),
    { faker: { seed: 1 }, maxAttempts: 5 },
  );
  for (let i = 0; i < 300; i++) {
    const { path } = assertThrows(
      () => generator.generate(),
      MockGenerationError,
    );
    assert(path.startsWith("both"), path);
  }
});

test("a message shows the ends of a long path, the error all of it", () => {
  const name = "x".repeat(500);
  const error = assertThrows(
    () => createMockGenerator(v.object({ [name]: v.never() })).generate(),
    MockGenerationError,
    "…",
  );
  assertEquals(error.path, name);
  assert(error.message.length < 400);
});
