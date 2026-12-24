/** Fields of one object that agree with each other. */
import { test } from "node:test";
import { assert, assertEquals } from "./+assert.ts";
import { base } from "@faker-js/faker";
import * as v from "valibot";
import {
  createMockGenerator,
  fake,
  locales,
  type MockGeneratorOptions,
  SKIP,
} from "../mod.ts";

function many<T extends v.ObjectEntries>(
  entries: T,
  options: MockGeneratorOptions = {},
) {
  return createMockGenerator(v.object(entries), {
    faker: { seed: 21 },
    ...options,
  }).generateMany(40);
}

const text = v.string();
const plainText = (value: string) =>
  value
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

test("a full name, an email and a username are made from the names", () => {
  const entries = {
    // Declared first, drawn last.
    email: v.pipe(text, v.email()),
    fullName: text,
    username: v.optional(text),
    firstName: text,
    lastName: text,
  };
  for (const locale of [locales.en, locales.fr]) {
    for (const user of many(entries, { faker: { seed: 1, locale } })) {
      const { firstName, lastName } = user;
      assert(user.fullName.includes(firstName), user.fullName);
      assert(user.fullName.includes(lastName), user.fullName);
      const [local] = user.email.split("@");
      assert(
        plainText(local!).includes(plainText(firstName)) ||
          plainText(local!).includes(plainText(lastName)),
        `${firstName} ${lastName}: ${user.email}`,
      );
    }
  }
  const [user] = many(entries);
  const declared = Object.keys(entries);
  assertEquals(
    Object.keys(user!),
    declared.filter((name) => name in user!),
  );
});

test("the locale orders the parts of a full name", () => {
  const people = many(
    { firstName: text, lastName: text, fullName: text },
    { faker: { seed: 1, locale: locales.ja } },
  );
  for (const { firstName, lastName, fullName } of people) {
    assertEquals(fullName, `${lastName} ${firstName}`);
  }
});

test("only the names of the same person are used", () => {
  const people = many({
    firstName: text,
    lastName: text,
    managerEmail: text,
    customerName: text,
    customerEmail: text,
  });
  let own = 0;
  for (const person of people) {
    const last = plainText(person.lastName);
    if (plainText(person.managerEmail).includes(last)) own++;
    const names = person.customerName.split(" ").map(plainText);
    const email = plainText(person.customerEmail);
    assert(names.some((name) => name.length > 2 && email.includes(name)));
  }
  assert(own <= 1, `${own} managers have the name of their employee`);
});

test("instants follow one another", () => {
  const instants = {
    deletedAt: v.nullable(v.date()),
    updatedAt: v.pipe(text, v.isoTimestamp()),
    createdAt: v.date(),
  };
  for (const { createdAt, updatedAt, deletedAt } of many(instants)) {
    const updated = new Date(updatedAt);
    assert(createdAt <= updated, `${createdAt} ${updatedAt}`);
    assert(deletedAt === null || deletedAt <= updated);
    assert(deletedAt === null || createdAt <= deletedAt);
    assert(updated.getTime() <= Date.UTC(2025, 0, 1));
  }
});

test("an end comes after its start, in the type of each", () => {
  const spans = many({
    startDate: v.date(),
    endDate: v.date(),
    checkIn: v.pipe(text, v.isoDate()),
    checkOut: v.pipe(text, v.isoDate()),
    current_period_end: v.number(),
    current_period_start: v.date(),
    dateDebut: v.pipe(text, v.isoDateTime()),
    dateFin: text,
    minPrice: v.number(),
    maxPrice: v.number(),
    min: v.number(),
    max: v.number(),
    startYear: v.bigint(),
    endYear: v.bigint(),
    ratingMax: v.number(),
    ratingMin: v.number(),
  });
  for (const span of spans) {
    assert(span.startDate < span.endDate);
    assert(span.checkIn < span.checkOut);
    assert(span.dateDebut.slice(0, 10) < span.dateFin);
    assert(span.minPrice <= span.maxPrice);
    assert(span.min < span.max);
    assert(span.startYear <= span.endYear);
    assert(span.ratingMin <= span.ratingMax && span.ratingMax <= 5);
  }
});

test("totals add up when nothing else may count", () => {
  const amount = v.number();
  for (const line of many({
    quantity: amount,
    unitPrice: amount,
    total: amount,
  })) {
    const exact = line.quantity * line.unitPrice;
    assert(Math.abs(line.total - exact) < 0.006, JSON.stringify(line));
    assertEquals(line.total, Number(line.total.toFixed(2)));
  }
  for (const order of many({ total: amount, subtotal: amount, tax: amount })) {
    assert(Math.abs(order.total - order.subtotal - order.tax) < 0.006);
  }
  const discounted = many({
    subtotal: amount,
    tax: amount,
    discount: amount,
    total: amount,
  });
  assert(discounted.some((o) => Math.abs(o.total - o.subtotal - o.tax) > 1));
});

test("an age is the one of the birth date, a slug that of the title", () => {
  const people = many({
    age: v.number(),
    birthDate: v.date(),
    title: text,
    slug: v.pipe(text, v.slug()),
  });
  for (const { age, birthDate, title, slug } of people) {
    assert(Math.abs(2025 - birthDate.getUTCFullYear() - age) <= 1);
    assertEquals(slug, title.toLowerCase().replaceAll(" ", "-"));
  }
});

test("the schema of a field wins over what follows from the others", () => {
  const values = many({
    firstName: text,
    lastName: text,
    username: v.pipe(text, v.regex(/^u\d{4}$/)),
    email: v.picklist(["a@b.co"]),
    minPrice: v.pipe(v.number(), v.minValue(100)),
    maxPrice: v.pipe(v.number(), v.maxValue(50)),
    quantity: v.number(),
    price: v.number(),
    total: v.pipe(v.number(), v.maxValue(1)),
    startDate: v.date(),
    endDate: v.pipe(v.date(), v.maxValue(new Date(0))),
  });
  for (const value of values) {
    assert(/^u\d{4}$/.test(value.username));
    assertEquals(value.email, "a@b.co");
    assert(value.maxPrice <= 50 && value.total <= 1);
    assert(value.endDate.getTime() <= 0);
  }
});

test("a check on the whole object is met without the names if need be", () => {
  const schema = v.pipe(
    v.object({ minAge: v.number(), maxAge: v.number() }),
    v.check(({ minAge, maxAge }) => minAge > maxAge),
  );
  const { minAge, maxAge } = createMockGenerator(schema, {
    faker: { seed: 1 },
  }).generate();
  assert(minAge > maxAge);
});

test("fake(), resolve and the caller's semantics win, and are followed", () => {
  const person = {
    firstName: v.pipe(
      text,
      fake(() => "Ada"),
    ),
    lastName: text,
    email: text,
    username: v.pipe(
      text,
      fake(() => "root"),
    ),
    fullName: text,
  };
  const values = many(person, {
    semantics: { fullname: () => "Someone" },
    resolve: ({ path }) => (path === "lastName" ? "Lovelace" : SKIP),
  });
  for (const value of values) {
    assertEquals(value.username, "root");
    assertEquals(value.fullName, "Someone");
    assert(/ada|lovelace/i.test(value.email), value.email);
  }
  const answered = many(person, {
    resolve: ({ path }) => (path === "email" ? "x@y.z" : SKIP),
  });
  assert(answered.every(({ email }) => email === "x@y.z"));
});

test("what is suggested to a field goes to no other", () => {
  const values = many({
    firstName: text,
    lastName: text,
    // One of the items at most is the person's.
    email: v.pipe(v.array(text), v.length(4)),
    username: v.object({ label: text, firstName: text }),
  });
  for (const { email, username, lastName } of values) {
    assertEquals(new Set(email).size, 4);
    assert(!username.label.includes(lastName));
    assert(!username.firstName.includes(lastName));
  }
});

test("semantics: false links nothing", () => {
  const values = many(
    { createdAt: v.date(), updatedAt: v.date() },
    { semantics: false },
  );
  assert(values.some(({ createdAt, updatedAt }) => updatedAt < createdAt));
});

test("the last update comes after all that happened, creation before", () => {
  const events = "updatedAt completedAt cancelledAt archivedAt revokedAt";
  const entries = Object.fromEntries(
    `${events} closedAt createdAt`.split(" ").map((name) => [name, v.date()]),
  );
  for (const instants of many(entries)) {
    for (const [name, instant] of Object.entries(instants)) {
      assert(instants["createdAt"]! <= instant, `${name} before the creation`);
      assert(instant <= instants["updatedAt"]!, `${name} after the update`);
    }
  }
});

test("a bill adds up, whatever of it is missing", () => {
  const amount = v.number();
  const bills = many({
    subtotal: amount,
    taxRate: amount,
    tax: amount,
    shipping: amount,
    discount: v.nullable(amount),
    total: amount,
  });
  for (const { subtotal, tax, taxRate, shipping, discount, total } of bills) {
    assert(shipping >= 0 && total >= 0, `${shipping} ${total}`);
    assert(Math.abs(tax - subtotal * taxRate) < 0.006);
    const off = discount ?? 0;
    const reduction = off > subtotal ? (subtotal * off) / 100 : off;
    assert(Math.abs(subtotal + tax + shipping - reduction - total) < 0.011);
  }
  // Without the amount itself, the rest of it makes no total.
  const partial = many({
    subtotal: v.optional(amount),
    shipping: amount,
    total: amount,
  }).filter(({ subtotal }) => subtotal === undefined);
  assert(partial.some(({ shipping, total }) => shipping !== total));
});

test("an upper end is above the lower one within the limits of both", () => {
  const whole = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100));
  const ranges = many({
    min: whole,
    max: whole,
    minPrice: v.number(),
    maxPrice: v.number(),
  });
  for (const { min, max, minPrice, maxPrice } of ranges) {
    assert(min <= max && minPrice <= maxPrice, `${min} ${max}`);
  }
  const equal = ranges.filter((one) => one.minPrice === one.maxPrice);
  assert(equal.length <= 1, `${equal.length} empty ranges`);
});

test("the page is one of those there are", () => {
  const pages = many({
    hasNextPage: v.boolean(),
    hasPreviousPage: v.boolean(),
    page: v.number(),
    pageSize: v.number(),
    total: v.number(),
    totalPages: v.number(),
  });
  for (const one of pages) {
    assertEquals(one.totalPages, Math.ceil(one.total / one.pageSize));
    assert(one.page >= 1 && one.page <= Math.max(1, one.totalPages));
    assertEquals(one.hasNextPage, one.page < one.totalPages);
    assertEquals(one.hasPreviousPage, one.page > 1);
  }
});

test("a bill comes to what its lines do, in the order declared", () => {
  const amount = v.number();
  const line = v.object({ quantity: amount, unitPrice: amount });
  const entries = {
    total: amount,
    subtotal: amount,
    taxes: amount,
    items: v.array(line),
  };
  for (const order of many(entries)) {
    const sum = order.items.reduce(
      (all, one) => all + one.quantity * one.unitPrice,
      0,
    );
    assert(Math.abs(order.subtotal - sum) < 0.011, `${order.subtotal} ${sum}`);
    assert(Math.abs(order.subtotal + order.taxes - order.total) < 0.011);
    assert(order.taxes <= order.subtotal * 0.2 + 0.01);
    assertEquals(Object.keys(order), Object.keys(entries));
  }
  const priced = v.object({ ...line.entries, lineTotal: amount });
  for (const { total, lines } of many({
    total: amount,
    lines: v.array(priced),
  }))
    assert(
      Math.abs(lines.reduce((all, one) => all + one.lineTotal, 0) - total) <
        0.011,
    );
});

test("a total next to a page counts, whatever the items hold", () => {
  const pages = many({
    items: v.array(v.object({ quantity: v.number(), price: v.number() })),
    page: v.number(),
    total: v.number(),
  });
  assert(pages.every(({ total }) => Number.isInteger(total)));
});

test("stays end after they start, journeys arrive after they leave", () => {
  const dates = {
    departureDate: v.date(),
    arrivalDate: v.date(),
    arrivalTime: v.date(),
    departureTime: v.date(),
    dischargeDate: v.date(),
    admissionDate: v.date(),
  };
  for (const one of many(dates)) {
    assert(one.arrivalDate < one.departureDate);
    assert(one.departureTime < one.arrivalTime);
    assert(one.admissionDate < one.dischargeDate);
  }
});

test("two codes of a country are of the same one", () => {
  const code = (size: number) => v.pipe(text, v.length(size));
  const codes = base.location!.country_code!;
  const country = { country: code(2), countryCode: code(3) };
  for (const one of many(country)) {
    const { alpha3 } = codes.find(({ alpha2 }) => alpha2 === one.country)!;
    assertEquals(one.countryCode, alpha3);
  }
  const same = many({ countryCode: code(2), country: code(2) });
  assert(same.every((one) => one.country === one.countryCode));
});

test("a number stays within those that bound it", () => {
  const number = v.number();
  const entries = {
    score: number,
    minScore: number,
    maxScore: number,
    enrolled: number,
    capacity: number,
    price: number,
    compareAtPrice: number,
  };
  for (const one of many(entries)) {
    assert(one.minScore <= one.score && one.score <= one.maxScore);
    assert(one.enrolled <= one.capacity);
    assert(one.price <= one.compareAtPrice);
  }
});
