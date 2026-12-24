/**
 * Names, places and addresses equal faker's, draw for draw: those of the
 * locked version, as another one may draw the same values in another order.
 */
import { test } from "node:test";
import {
  base,
  en,
  Faker,
  type LocaleDefinition,
  type Randomizer,
} from "@faker-js/faker";
import * as v from "valibot";
import { locales } from "../mod.ts";
import * as fast from "../src/fast-values.ts";
import { assert, assertEquals, assertThrows } from "./+assert.ts";

type Values = Record<string, (faker: Faker) => string>;

const given = { firstName: "Zoë", lastName: "O'Neil Świątek" };

/** Each function, next to the method of faker's it stands for. */
const pairs: [name: string, own: Values[string], faker: Values[string]][] = [
  ["firstName", fast.firstName, (f) => f.person.firstName()],
  [
    "firstName of a sex",
    (f) => fast.firstName(f, "female"),
    (f) => f.person.firstName("female"),
  ],
  ["lastName", fast.lastName, (f) => f.person.lastName()],
  [
    "lastName of a sex",
    (f) => fast.lastName(f, "male"),
    (f) => f.person.lastName("male"),
  ],
  ["fullName", fast.fullName, (f) => f.person.fullName()],
  [
    "fullName of given names",
    (f) => fast.fullName(f, { ...given, sex: "female" }),
    (f) => f.person.fullName({ ...given, sex: "female" }),
  ],
  ["jobTitle", fast.jobTitle, (f) => f.person.jobTitle()],
  ["city", fast.city, (f) => f.location.city()],
  ["streetAddress", fast.streetAddress, (f) => f.location.streetAddress()],
  ["zipCode", fast.zipCode, (f) => f.location.zipCode()],
  ["phoneNumber", fast.phoneNumber, (f) => f.phone.number()],
  ["companyName", fast.companyName, (f) => f.company.name()],
  ["sentence", fast.sentence, (f) => f.lorem.sentence()],
  ["username", fast.username, (f) => f.internet.username()],
  [
    "username of given names",
    (f) => fast.username(f, given),
    (f) => f.internet.username(given),
  ],
  ["email", fast.email, (f) => f.internet.email()],
  [
    "email of given names",
    (f) => fast.email(f, given),
    (f) => f.internet.email(given),
  ],
  ["domainName", fast.domainName, (f) => f.internet.domainName()],
  ["url", fast.url, (f) => f.internet.url()],
];

const DRAWS = 100;

function assertSame(
  label: string,
  create: () => Faker,
  names: readonly string[] = pairs.map(([name]) => name),
): void {
  for (const [name, own, expected] of pairs) {
    if (!names.includes(name)) continue;
    const [one, other] = [create(), create()];
    for (let i = 0; i < DRAWS; i++) {
      assertEquals(own(one), expected(other), `${label}, ${name}, draw ${i}`);
    }
  }
}

const seeded = (...locale: LocaleDefinition[]) =>
  new Faker({ locale: [...locale, en, base], seed: 11 });

test("every value of every exported locale is the one faker draws", () => {
  const names = pairs.map(([name]) => name);
  // Letters that are more than a Latin one with an accent are left to faker,
  // and hosts without Latin words are random letters: valid, but others.
  const spelled = names.filter((name) => !/^(username|email)$/.test(name));
  const named = spelled.filter((name) => !/^(domainName|url)$/.test(name));
  for (const [name, locale] of Object.entries(locales)) {
    const compared = ["ko", "zh"].includes(name)
      ? named
      : ["ru", "ja", "ar", "da", "pl", "tr", "th"].includes(name)
        ? spelled
        : names;
    assertSame(name, () => seeded(locale), compared);
  }
});

test("emails and URLs of every locale are valid, and vary", () => {
  const email = v.pipe(v.string(), v.email(), v.maxLength(100));
  const url = v.pipe(v.string(), v.url());
  for (const [name, locale] of Object.entries(locales)) {
    const faker = seeded(locale);
    const emails = Array.from({ length: DRAWS }, () => fast.email(faker));
    const urls = Array.from({ length: DRAWS }, () => fast.url(faker));
    for (const text of emails) assert(v.is(email, text), `${name}: ${text}`);
    for (const text of urls) assert(v.is(url, text), `${name}: ${text}`);
    assert(new Set(emails).size > 0.9 * DRAWS, `${name}: few emails`);
    assert(new Set(urls).size > 0.9 * DRAWS, `${name}: few URLs`);
  }
});

test("colours are written like faker's", () => {
  const faker = seeded();
  const colours = Array.from({ length: DRAWS }, () => fast.rgb(faker));
  for (const text of colours) assert(/^#[\da-f]{6}$/.test(text), text);
  assertEquals(new Set(colours.join("")).size, 17);
});

test("a randomizer of the user's is drawn from", () => {
  const create = () => {
    let state = 0;
    const randomizer: Randomizer = {
      next: () => (state = (state + 0.381966) % 1),
      seed: () => {},
    };
    return new Faker({ locale: [en, base], randomizer });
  };
  assertSame("custom randomizer", create);
});

test("generators of several locales can take turns", () => {
  const create = () => [seeded(locales.fr), seeded(locales.ja), seeded()];
  const [ones, others] = [create(), create()];
  for (let i = 0; i < 30; i++) {
    for (const [index, faker] of ones.entries()) {
      assertEquals(fast.fullName(faker), others[index]!.person.fullName());
    }
  }
});

test("patterns may hold data, calls and patterns in turn", () => {
  const locale = {
    location: {
      city_pattern: [
        '{{location.city_name}}-{{number.int({"min": 10, "max": 99})}}',
        '{{color.human}} {{helpers.arrayElement(["a", "b"])}} {{',
        "{{location.county}}",
        "{{location.city_name}}",
      ],
      city_name: ["Ys", "New {{animal.dog}}"],
      county: ["Kent", "Essex"],
      street_address: { normal: "{{location.city}}" },
    },
  } as unknown as LocaleDefinition;
  const create = () => seeded(locale);
  const texts = new Set(Array.from({ length: 300 }, () => fast.city(create())));
  assertEquals(texts.size, 1);
  const faker = create();
  for (let i = 0; i < 300; i++) texts.add(fast.city(faker));
  const all = [...texts].join("\n");
  for (const part of [
    /^Ys-\d\d$/m,
    /^New \w+/m,
    /^\w.* [ab] \{\{$/m,
    /^Kent$/m,
  ]) {
    assert(part.test(all), `no city like ${part}`);
  }
  assert(!/\{\{\w/.test(all), "a placeholder is left");
  assert(fast.streetAddress(faker) !== "");
});

test("data of another shape is left to faker", () => {
  const locale = {
    phone_number: { format: { human: ["12"] } },
    person: { last_name_pattern: null, first_name: { male: ["Al", "Bo"] } },
    company: { name_pattern: ["{{person.lastName(oops}}", "Acme"] },
  } as unknown as LocaleDefinition;
  const create = () => seeded(locale);
  assertSame("odd", create, ["lastName", "phoneNumber"]);
  assertEquals(fast.firstName(create(), "male").length, 2);
});

test("data that is missing is reported as faker does", () => {
  const faker = new Faker({ locale: base, seed: 1 });
  for (const draw of [fast.firstName, fast.city, fast.email, fast.url]) {
    assertThrows(() => draw(faker), Error, "missing in this locale");
  }
});
