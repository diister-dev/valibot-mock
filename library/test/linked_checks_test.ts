/**
 * Checks that link several fields are met by editing the values drawn: always
 * where that is possible, without touching what a hook supplied, and without
 * replacing the values of a check that chance meets.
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

const password = () => v.pipe(v.string(), v.minLength(8));
const amount = () => v.pipe(v.number(), v.minValue(0), v.maxValue(1000));
const id = () => v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10));
const optional = () => v.optional(v.pipe(v.string(), v.minLength(1)));
const isUnique = (values: any[]) => new Set(values).size === values.length;
const total = (values: number[]) => values.reduce((a, b) => a + b, 0);

function draw<T extends v.GenericSchema>(
  schema: T,
  count: number,
  options: MockGeneratorOptions = {},
): v.InferOutput<T>[] {
  return Array.from({ length: count }, (_, seed) =>
    createMockGenerator(schema, { faker: { seed }, ...options }).generate(),
  );
}

const account = v.object({ password: password(), confirm: v.string() });
const span = v.object({ start: v.date(), end: v.date() });

/** Schemas whose values, all identities, are parsed again. */
const SCHEMAS: Record<string, v.GenericSchema> = {
  "a confirmation, forwarded": v.pipe(
    account,
    v.forward(
      v.partialCheck(
        [["password"], ["confirm"]],
        (input) => input.password === input.confirm,
      ),
      ["confirm"],
    ),
  ),
  "a confirmation, checked on the whole": v.pipe(
    account,
    v.check((input) => input.password === input.confirm),
  ),
  "a nested field, reported by a raw check": v.pipe(
    v.object({ user: account }),
    v.rawCheck(({ dataset, addIssue }) => {
      if (!dataset.typed) return;
      const { user } = dataset.value;
      if (user.password === user.confirm) return;
      addIssue({
        path: [
          {
            type: "object",
            origin: "value",
            input: dataset.value,
            key: "user",
            value: user,
          },
        ],
      });
    }),
  ),
  "as many values as labels in every dataset": v.pipe(
    v.object({
      labels: v.pipe(v.array(v.string()), v.minLength(2)),
      datasets: v.pipe(
        v.array(
          v.object({ data: v.pipe(v.array(v.number()), v.minLength(2)) }),
        ),
        v.minLength(3),
      ),
    }),
    v.check(({ labels, datasets }) =>
      datasets.every(({ data }) => data.length === labels.length),
    ),
  ),
  "several checks": v.pipe(
    v.object({
      ...account.entries,
      ...span.entries,
      email: v.optional(v.pipe(v.string(), v.email())),
      phone: v.optional(v.string()),
    }),
    v.check((input) => input.password === input.confirm),
    v.check((input) => input.start < input.end),
    v.check((input) => !!input.email || !!input.phone),
  ),
  "one check of several things": v.pipe(
    v.object({ ...account.entries, ...span.entries }),
    v.check((i) => i.password === i.confirm && i.start < i.end),
  ),
  "a chain of numbers": v.pipe(
    v.object({ min: v.number(), max: v.number(), usual: v.number() }),
    v.check((input) => input.min < input.usual && input.usual < input.max),
  ),
  "a bounded duration": v.pipe(
    span,
    v.check((input) => input.end > input.start),
    v.check((input) => +input.end - +input.start <= 3_600_000 * 8),
  ),
  "one field out of five": v.pipe(
    v.object({
      a: optional(),
      b: optional(),
      c: optional(),
      d: optional(),
      e: optional(),
    }),
    v.check((input) => Object.values(input).filter(Boolean).length === 1),
  ),
  "fields that another one requires": v.pipe(
    v.object({
      type: v.literal("company"),
      name: v.nullish(v.string()),
      vat: v.nullish(v.string()),
      address: v.nullish(v.object({ city: v.string() })),
      contact: v.nullish(v.string()),
    }),
    v.check(
      ({ type, ...others }) =>
        type !== "company" ||
        [others.name, others.vat, others.address, others.contact].every(
          (value) => value != null,
        ),
    ),
  ),
  "an invoice": v.pipe(
    v.object({
      lines: v.pipe(
        v.array(v.object({ price: amount(), quantity: id() })),
        v.minLength(1),
      ),
      shipping: amount(),
      total: v.number(),
    }),
    v.check(({ lines, shipping, total: all }) => {
      const sum = total(lines.map((line) => line.price * line.quantity));
      return Math.abs(sum + shipping - all) < 0.01;
    }),
  ),
  "shares of 100 %": v.pipe(
    v.array(v.object({ share: v.pipe(v.number(), v.integer()) })),
    v.minLength(2),
    v.check((items) => total(items.map((item) => item.share)) === 100),
  ),
  "a count": v.pipe(
    v.object({ items: v.array(v.string()), count: v.number() }),
    v.check((input) => input.count === input.items.length),
  ),
  "a count of all the items of several lists, and of each": v.pipe(
    v.object({
      teams: v.pipe(
        v.array(v.object({ members: v.array(v.string()), size: v.number() })),
        v.minLength(2),
      ),
      headcount: v.number(),
    }),
    v.check(({ teams }) =>
      teams.every(({ members, size }) => size === members.length),
    ),
    v.check(
      ({ teams, headcount }) =>
        headcount === total(teams.map(({ members }) => members.length)),
    ),
  ),
  "a percentage taken off, on lines too": v.pipe(
    v.object({
      lines: v.pipe(
        v.array(v.object({ list: amount(), off: id(), net: v.number() })),
        v.minLength(2),
      ),
      due: v.number(),
      rate: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
      gross: v.number(),
    }),
    v.check(({ lines }) =>
      lines.every(
        ({ list, off, net }) => Math.abs(net - list * (1 - off / 100)) < 0.01,
      ),
    ),
    v.check(
      ({ due, rate, gross }) => Math.abs(gross - due * (1 + rate)) < 0.01,
    ),
  ),
  "unique items": v.pipe(
    v.array(v.picklist(["a", "b", "c", "d", "e", "f"])),
    v.minLength(5),
    v.check(isUnique),
  ),
  "unique ids": v.pipe(
    v.array(v.object({ id: id(), name: v.string() })),
    v.minLength(6),
    v.check((items) => isUnique(items.map((item) => item.id))),
  ),
  "periods in order": v.pipe(
    v.array(v.object({ from: v.number(), to: v.number() })),
    v.minLength(4),
    v.check((items) =>
      items.every(
        ({ from, to }, i) => from < to && (i === 0 || items[i - 1]!.to <= from),
      ),
    ),
  ),
  "references to a list": v.pipe(
    v.object({
      users: v.array(v.object({ id: v.pipe(v.string(), v.uuid()) })),
      posts: v.pipe(
        v.array(v.object({ author: v.pipe(v.string(), v.uuid()) })),
        v.minLength(1),
      ),
    }),
    v.check(({ users, posts }) =>
      posts.every(({ author }) => users.some((user) => user.id === author)),
    ),
  ),
  "a booking": v.pipe(
    v.object({
      arrival: v.date(),
      left: v.date(),
      nights: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(30)),
      perNight: amount(),
      due: v.number(),
    }),
    v.check(({ arrival, left }) => left > arrival),
    v.check(({ arrival, left, nights }) => {
      const days = (left.getTime() - arrival.getTime()) / 86_400_000;
      return Math.round(days) === nights;
    }),
    v.check((one) => Math.abs(one.due - one.nights * one.perNight) < 0.01),
  ),
  "a tournament": v.pipe(
    v.object({
      teams: v.pipe(
        v.array(v.object({ id: v.string(), seed: id() })),
        v.minLength(4),
        v.maxLength(8),
      ),
      matches: v.array(v.object({ home: v.string(), away: v.string() })),
      winner: v.string(),
    }),
    v.check(({ teams }) => isUnique(teams.map((team) => team.seed))),
    v.check(({ teams, winner }) => teams.some(({ id }) => id === winner)),
    v.check(({ teams, matches }) => {
      const ids = teams.map((team) => team.id);
      return matches.every(
        ({ home, away }) =>
          home !== away && ids.includes(home) && ids.includes(away),
      );
    }),
  ),
  "a single field out of ten": v.pipe(
    v.object(
      Object.fromEntries([..."abcdefghij"].map((name) => [name, optional()])),
    ),
    v.check((input) => Object.keys(input).length === 1),
  ),
  "as many answers as questions": v.pipe(
    v.object({ questions: v.array(v.string()), answers: v.array(v.number()) }),
    v.check((input) => input.questions.length === input.answers.length),
  ),
  "the options of an intersection": v.intersect([
    v.pipe(
      account,
      v.check((input) => input.password === input.confirm),
    ),
    v.object({ id: v.number() }),
  ]),
  "the options of a variant": v.pipe(
    v.variant("kind", [
      v.object({ kind: v.literal("text"), one: v.string(), two: v.string() }),
      v.object({ kind: v.literal("size"), one: v.number(), two: v.number() }),
    ]),
    v.check((input) => input.one === input.two),
  ),
  "a checked object in each item": v.object({
    rows: v.pipe(
      v.array(
        v.pipe(
          account,
          v.check((input) => input.password === input.confirm),
        ),
      ),
      v.length(5),
    ),
  }),
};

for (const [name, schema] of Object.entries(SCHEMAS)) {
  test(`meets ${name}`, () => {
    for (const value of draw(schema, 40)) assert(v.is(schema, value));
  });
}

test("the seed decides of the repairs", () => {
  for (const name of ["several checks", "an invoice", "unique ids"]) {
    const values = () =>
      createMockGenerator(SCHEMAS[name]!, {
        faker: { seed: 3 },
      }).generateMany(60);
    assertEquals(values(), values());
  }
});

test("the transformations are applied to the repaired input", () => {
  const time = v.pipe(
    v.string(),
    v.isoTimestamp(),
    v.transform((text) => new Date(text)),
  );
  const schema = v.pipe(
    v.object({
      from: time,
      to: time,
      mail: v.pipe(v.string(), v.email(), v.toLowerCase()),
      again: v.pipe(v.string(), v.email(), v.toLowerCase()),
    }),
    v.check((input) => input.from < input.to),
    // Under other names than those of the input.
    v.transform((input) => ({ x: input.mail, y: input.again, ...input })),
    v.transform(({ x, y, from, to }) => ({ x, y, range: [from, to] })),
    v.check((input) => input.x === input.y),
  );
  for (const { x, y, range } of draw(schema, 40)) {
    assertEquals(x, y);
    assert(range[0]! < range[1]!);
  }
});

test("what a hook supplies stays, its siblings follow", () => {
  const start = new Date("2090-01-01");
  const faked = v.pipe(
    v.object({
      start: v.pipe(
        v.date(),
        fake(() => start),
      ),
      end: v.date(),
    }),
    v.check((input) => input.start < input.end),
  );
  for (const value of draw(faked, 40)) assert(value.start === start);

  const first = v.pipe(
    v.object({ one: password(), two: password() }),
    v.check((input) => input.one === input.two),
  );
  for (const hooked of ["one", "two"]) {
    const values = draw(first, 10, {
      resolve: ({ path }) => (path === hooked ? "from the hook" : SKIP),
    });
    for (const value of values) {
      assertEquals(value, { one: "from the hook", two: "from the hook" });
    }
  }

  const budget = v.pipe(
    v.object({
      total: v.number(),
      items: v.pipe(v.array(v.object({ cost: amount() })), v.minLength(3)),
    }),
    v.check(
      (input) => total(input.items.map((item) => item.cost)) === input.total,
    ),
  );
  const values = draw(budget, 20, {
    resolve: ({ path }) => (path === "total" ? 250 : SKIP),
  });
  for (const value of values) assertEquals(value.total, 250);
});

test("fake() on one side of an intersection leaves the other free", () => {
  const fixed = { a: 5, b: 6 };
  const schema = v.pipe(
    v.intersect([
      v.pipe(
        v.object({ a: v.number(), b: v.number() }),
        fake(() => fixed),
      ),
      v.object({ c: v.number() }),
    ]),
    v.check((input) => input.c === input.a),
  );
  for (const value of draw(schema, 40)) {
    assertEquals(value, { ...fixed, c: 5 });
  }
  assertEquals(fixed, { a: 5, b: 6 });
});

test("hooks that contradict the check fail, and are not overruled", () => {
  const schema = v.pipe(
    v.object({ one: v.string(), two: v.string(), three: v.string() }),
    v.check((input) => input.one === input.two, "not the same"),
  );
  const error = assertThrows(
    () =>
      draw(schema, 1, {
        resolve: ({ path }) => (["one", "two"].includes(path) ? path : SKIP),
      }),
    MockGenerationError,
    "not the same",
  );
  assertEquals(error.path, "");
});

test("a check that chance meets keeps the values chance gives", () => {
  const ordered = v.pipe(
    span,
    v.check((input) => input.start <= input.end),
  );
  for (const value of draw(ordered, 300)) assert(value.start < value.end);

  // Three digits out of ten.
  const third = v.pipe(
    v.object({ digit: id(), other: v.string() }),
    v.check((input) => input.digit % 3 === 0),
  );
  const generator = createMockGenerator(third, { faker: { seed: 1 } });
  const counts = new Map<number, number>();
  for (const { digit } of generator.generateMany(900)) {
    counts.set(digit, (counts.get(digit) ?? 0) + 1);
  }
  for (const digit of [3, 6, 9]) {
    const count = counts.get(digit) ?? 0;
    assert(count > 240 && count < 360, `${digit}: ${count} of 900`);
  }
});

test("a repaired field keeps the meaning of its name", () => {
  const schema = v.object({
    email: v.pipe(v.array(v.string()), v.length(4), v.check(isUnique)),
  });
  const generator = createMockGenerator(schema, {
    faker: { seed: 1 },
    semantics: {
      email: (faker) => `${faker.string.fromCharacters("abcde")}@x.org`,
    },
  });
  for (const { email } of generator.generateMany(50)) {
    for (const one of email) assert(one.endsWith("@x.org"), one);
  }
});

const cents = (value: number) => Math.round(value * 100);

test("what follows from a repaired field is drawn again", () => {
  const invoice = v.pipe(
    v.object({
      lines: v.pipe(v.array(v.object({ amount: v.number() })), v.minLength(1)),
      subtotal: v.number(),
      tax: v.number(),
      total: v.number(),
    }),
    // It does not read the total.
    v.check(
      ({ lines, subtotal }) =>
        cents(total(lines.map((line) => line.amount))) === cents(subtotal),
    ),
  );
  for (const value of draw(invoice, 40)) {
    assertEquals(cents(value.subtotal + value.tax), cents(value.total));
  }
  // Without the names nothing follows, and the check is still met.
  for (const value of draw(invoice, 40, { semantics: false })) {
    assert(v.is(invoice, value));
  }

  const person = v.pipe(
    v.object({
      firstName: v.string(),
      lastName: v.string(),
      email: v.string(),
    }),
    v.check(({ firstName, lastName }) => firstName[0] === lastName[0]),
  );
  for (const { firstName, email } of draw(person, 40)) {
    assertEquals(email[0], firstName.normalize("NFD")[0]);
  }
  const resolve: MockGeneratorOptions["resolve"] = ({ path }) =>
    path === "email" ? "own@x.org" : SKIP;
  for (const { email } of draw(person, 40, { resolve })) {
    assertEquals(email, "own@x.org");
  }
});

test("a check that no name suits costs their meaning to its fields alone", () => {
  const schema = v.pipe(
    v.object({ ...account.entries, city: v.string(), age: v.number() }),
    v.check((input) => input.password === input.confirm),
    v.check((input) => input.age > 100),
  );
  for (const { city } of draw(schema, 40)) {
    assert(/^\D{3,}$/.test(city), city);
  }
});

test("reading a method of the value draws no field of that name", () => {
  const schema = v.pipe(
    v.objectWithRest({ one: v.string(), two: v.string() }, v.string()),
    v.check((input) => input.hasOwnProperty("one") && input.one === input.two),
  );
  for (const value of draw(schema, 20)) {
    assert(!Object.hasOwn(value, "hasOwnProperty"));
  }
});

test("a gap between two bounds varies", () => {
  const hours = ({ start, end }: v.InferOutput<typeof span>) =>
    (end.getTime() - start.getTime()) / 3_600_000;
  const slot = v.pipe(
    span,
    v.check((input) => hours(input) >= 1 && hours(input) <= 12),
  );
  assert(new Set(draw(slot, 40).map(hours)).size > 10);
});

test("a check on the items of a list is not met by empty ones", () => {
  const line = v.object({ a: v.number(), b: v.number(), c: v.number() });
  const schema = v.pipe(
    v.object({ lines: v.array(line) }),
    v.check(({ lines }) => lines.every(({ a, b, c }) => a * b === c)),
  );
  const empty = draw(schema, 200).filter(({ lines }) => lines.length === 0);
  assert(empty.length > 0 && empty.length < 40, `${empty.length} empty`);
  // Unless it asks for that.
  const none = v.pipe(
    v.object({ lines: v.array(line) }),
    v.check(({ lines }) => lines.length === 0),
  );
  for (const { lines } of draw(none, 50)) assertEquals(lines, []);
});

test("the references of a list are found, and it is not emptied", () => {
  const values = draw(SCHEMAS["a tournament"]!, 100) as { matches: [] }[];
  const empty = values.filter(({ matches }) => matches.length === 0);
  assert(empty.length < 10, `${empty.length} empty`);
});

test("the lines of a long list are repaired at once", () => {
  const line = v.object({ count: v.number(), price: v.number() });
  const schema = v.pipe(
    v.object({ lines: v.pipe(v.array(line), v.length(4000)), due: v.number() }),
    v.check(
      ({ lines, due }) =>
        Math.abs(due - lines.reduce((a, b) => a + b.count * b.price, 0)) < 1,
    ),
  );
  const start = performance.now();
  draw(schema, 1);
  assert(performance.now() - start < 1500);
});

test("a hopeless check costs little more than its attempts", () => {
  let calls = 0;
  const count = (schema: v.GenericSchema) => {
    calls = 0;
    const generator = createMockGenerator(schema, { faker: { seed: 1 } });
    assertThrows(() => generator.generate(), MockGenerationError, "refused");
    return calls;
  };
  const row = v.object({
    text: optional(),
    size: v.number(),
    price: v.number(),
    from: v.date(),
    to: v.date(),
  });
  // It reads nothing, which takes ten calls to know: nothing is edited.
  const blind = v.check<any, string>(() => ++calls === 0, "refused");
  assertEquals(count(v.pipe(row, blind)), 110);
  const reading = v.check<any, string>((value) => {
    calls++;
    return JSON.stringify(value) === "";
  }, "refused");
  // The edits, and as many calls to watch what the check reads.
  assert(count(v.pipe(row, reading)) <= 1200, `${calls} calls`);
  const rows = v.pipe(v.array(row), v.minLength(8), reading);
  assert(count(rows) <= 1200, `${calls} calls`);
});

test("a repaired value holds nothing its schema does not declare", () => {
  const seats = v.pipe(
    v.object({
      users: v.set(v.object({ id: v.string() })),
      seats: v.set(v.object({ id: v.string(), row: v.number() })),
    }),
    v.check(({ users, seats }) => users.size === seats.size),
  );
  const payment = v.variant("type", [
    v.object({ type: v.literal("card"), amount: v.number() }),
    v.object({ type: v.literal("sepa"), fee: v.number() }),
  ]);
  const order = v.pipe(
    v.object({
      // The first draw of a refused option leaves its fields behind.
      payment: v.pipe(
        payment,
        v.check((one) => ("fee" in one ? one.fee : one.amount) > 300),
      ),
      total: v.number(),
    }),
    v.check(({ payment, total }) => {
      const { amount = 0, fee = 0 } = payment as Record<string, any>;
      return amount + fee === total;
    }),
  );
  // Nested: the root has no check that would parse it once more.
  for (const { z } of draw(v.object({ z: seats }), 300)) {
    assert([...z.users].every((user) => !("row" in user)));
  }
  for (const { z } of draw(v.object({ z: order }), 600)) {
    assertEquals(Object.keys(z.payment).length, 2);
  }
});

test("a hopeless check does not multiply the repairs below it", () => {
  let calls = 0;
  const line = v.pipe(
    v.object({ a: v.number(), b: v.number(), c: v.number() }),
    v.check(({ a, b, c }) => {
      calls++;
      return a * b === c;
    }),
  );
  const schema = v.pipe(
    v.object({ lines: v.pipe(v.array(line), v.length(50)), size: v.number() }),
    v.check(({ size }) => size === 0.123),
  );
  const generator = createMockGenerator(schema, { faker: { seed: 1 } });
  assertThrows(() => generator.generate(), MockGenerationError);
  assert(calls < 15_000, `${calls} calls`);
});
