/**
 * Semantic field-name tier — realistic values for fields whose ENTRY KEY
 * carries meaning, locale-aware and seed-deterministic. Precedence locks:
 * explicit fake() metadata and validator pipes always beat the key semantic.
 */
import { test } from "node:test";
import { assert, assertEquals, assertNotEquals } from "./+assert.ts";
import { base } from "@faker-js/faker";
import * as v from "valibot";
import {
  createMockGenerator,
  DEFAULT_SEMANTICS,
  fake,
  locales,
  type MockGeneratorOptions,
  type SemanticGenerator,
} from "../mod.ts";
import { normalizeSemanticKey } from "../src/semantics.ts";

const personSchema = v.object({
  firstname: v.string(),
  lastname: v.string(),
  email: v.string(),
  city: v.string(),
  note: v.string(),
});

test("semantics — known keys yield realistic values, unknown keys keep the random fallback", () => {
  const gen = createMockGenerator(personSchema, {
    faker: { locale: [locales.en], seed: 7 },
  });
  const doc = gen.generate();
  // Names: letters (with possible spaces/'/-), never bare alphanumeric noise.
  assert(
    /^[A-Za-zÀ-ÿ' -]+$/.test(doc.firstname),
    `firstname looks random: ${doc.firstname}`,
  );
  assert(
    /^[A-Za-zÀ-ÿ' -]+$/.test(doc.lastname),
    `lastname looks random: ${doc.lastname}`,
  );
  // Email by KEY (no v.email() pipe on this field).
  assert(doc.email.includes("@"), `email not realistic: ${doc.email}`);
  assert(/^[A-Za-zÀ-ÿ' -]+$/.test(doc.city), `city looks random: ${doc.city}`);
  // `note` has no semantic → plain random string is fine (just present).
  assertEquals(typeof doc.note, "string");
});

test("semantics — seed makes the realistic tier deterministic", () => {
  const a = createMockGenerator(personSchema, {
    faker: { locale: [locales.fr], seed: 42 },
  }).generate();
  const b = createMockGenerator(personSchema, {
    faker: { locale: [locales.fr], seed: 42 },
  }).generate();
  assertEquals(a, b);
  const c = createMockGenerator(personSchema, {
    faker: { locale: [locales.fr], seed: 43 },
  }).generate();
  assertNotEquals(a, c);
});

test("semantics — key normalization: first_name / First-Name / firstName all match", () => {
  assertEquals(normalizeSemanticKey("first_name"), "firstname");
  assertEquals(normalizeSemanticKey("First-Name"), "firstname");
  assertEquals(normalizeSemanticKey("firstName"), "firstname");
  const gen = createMockGenerator(
    v.object({ first_name: v.string(), lastName: v.string() }),
    { faker: { locale: [locales.en], seed: 1 } },
  );
  const doc = gen.generate();
  assert(/^[A-Za-zÀ-ÿ' -]+$/.test(doc.first_name));
  assert(/^[A-Za-zÀ-ÿ' -]+$/.test(doc.lastName));
});

test("semantics — length constraints stay sovereign (redraw, else random fallback)", () => {
  // maxLength 5: a longer name is drawn again, never truncated.
  const short = createMockGenerator(
    v.object({ firstname: v.pipe(v.string(), v.maxLength(5)) }),
    { faker: { locale: [locales.en], seed: 7 } },
  ).generate();
  assert(short.firstname.length <= 5);
  // minLength 25: no realistic first name reaches it → random fallback, valid.
  const long = createMockGenerator(
    v.object({ firstname: v.pipe(v.string(), v.minLength(25)) }),
    { faker: { locale: [locales.en], seed: 7 } },
  ).generate();
  assert(long.firstname.length >= 25);
});

test("semantics — validator pipes win over the key (a firstname with v.email() is an email)", () => {
  const gen = createMockGenerator(
    v.object({ firstname: v.pipe(v.string(), v.email()) }),
    { faker: { locale: [locales.en], seed: 7 } },
  );
  assert(gen.generate().firstname.includes("@"));
});

test("semantics — explicit fake() metadata wins over the key", () => {
  const gen = createMockGenerator(
    v.object({
      firstname: v.pipe(
        v.string(),
        fake(() => "FORCED"),
      ),
    }),
    { faker: { locale: [locales.en], seed: 7 } },
  );
  assertEquals(gen.generate().firstname, "FORCED");
});

test("semantics — custom table extends/overrides defaults; false disables the tier", () => {
  // Consumer maps the ambiguous `displayname` to company names.
  const custom = createMockGenerator(v.object({ displayName: v.string() }), {
    faker: { locale: [locales.en], seed: 7 },
    semantics: { displayname: (f) => f.company.name() },
  }).generate();
  assert(custom.displayName.length > 2);
  assert(
    !(normalizeSemanticKey("displayName") in DEFAULT_SEMANTICS),
    "displayname must NOT be a default (ambiguous)",
  );

  // Disabled: firstname falls back to random alphanumerics (letters+digits mix
  // over a few samples — at minimum it must not throw and stays a string).
  const off = createMockGenerator(personSchema, {
    faker: { locale: [locales.en], seed: 7 },
    semantics: false,
  }).generate();
  assertEquals(typeof off.firstname, "string");
});

const NOW = Date.UTC(2025, 0, 1);
const DAY = 86_400_000;

/** Values of one field drawn alone, so that nothing else explains it. */
function draw<T>(
  key: string,
  schema: v.GenericSchema<unknown, T>,
  options: MockGeneratorOptions = {},
): T[] {
  return createMockGenerator(v.object({ [key]: schema }), {
    faker: { seed: 11 },
    ...options,
  })
    .generateMany(25)
    .map((value) => value[key] as T);
}

/** What random text never looks like all of the time. */
const LOOKS = {
  email: /^\S+@\S+\.\w+$/,
  url: /^https?:\/\//,
  words: /^\p{Lu}[\p{L}'’-]*( [\p{L}'’-]+)+[.?]?/u,
  person: /^[\p{L}'’.-]+( [\p{L}'’.-]+)+$/u,
  day: /^\d{4}-\d\d-\d\d$/,
  instant: /^\d{4}-\d\d-\d\dT[\d:.]+Z$/,
};

test("semantics — strings: exact keys, endings and French compounds", () => {
  const cases: [keys: string, look: RegExp][] = [
    ["courriel customerEmail contact_email emails adresseMail", LOOKS.email],
    ["url callbackUrl homepage lien imageUrl avatar cover_image", LOOKS.url],
    ["title bookTitle comment message notes", LOOKS.words],
    ["customerName guest_name nomClient author", LOOKS.person],
    ["timeZone", /^[A-Z]\w+(\/[\w+-]+)*$/],
    ["currency devise", /^[A-Z]{3}$/],
    ["iban", /^[A-Z]{2}\d{2}[A-Z\d]+$/],
    ["ip lastLoginIp", /^\d+\.\d+\.\d+\.\d+$/],
    ["slug", /^[a-z\d]+(-[a-z\d]+)*$/],
    ["version appVersion", /^\d+\.\d+\.\d+$/],
    ["id userId customer_ids villeId", /^[A-Za-z\d]{20}$/],
    ["cardLast4", /^\d{4}$/],
    ["createdAt creeLe créeLe shippedAt readAt", LOOKS.instant],
    ["birthDate dateNaissance orderDate deadline", LOOKS.day],
  ];
  for (const [keys, look] of cases) {
    for (const key of keys.split(" ")) {
      for (const value of draw(key, v.string())) {
        assert(look.test(value), `${key}: ${JSON.stringify(value)}`);
      }
    }
  }
});

test("semantics — strings: names that only contain a known word get neutral ones", () => {
  const keys =
    "emailVerified cityCount addressType walletAddress hasPhone sendMail " +
    "emailTemplate imageAlt programmingLanguage dateFormat velocity airport " +
    "lookAt format candidate telephoneVerifie";
  for (const key of keys.split(" ")) {
    for (const value of draw(key, v.string())) {
      assert(/^[a-z]+( [a-z]+){0,2}$/.test(value), `${key}: ${value}`);
    }
  }
});

test("semantics — numbers are of the order their name suggests", () => {
  const cases: [keys: string, min: number, max: number, decimals: number][] = [
    ["age", 18, 80, 0],
    ["price unitPrice montantHT pricePerNight refundedAmount", 5, 500, 2],
    ["quantity stock itemCount nombreEnfants totalUsers", 0, 500, 0],
    ["percentage discountPercentage humidity", 0, 100, 0],
    ["taxRate", 0, 1, 2],
    ["rating averageRating", 1, 5, 1],
    ["year graduationYear", 2015, 2025, 0],
    ["month", 1, 12, 0],
    ["latitude lat", -90, 90, 5],
    ["port", 1024, 65535, 0],
    ["id userId", 1, 1_000_000, 0],
    ["createdAt timestamp", NOW - 366 * DAY, NOW, 0],
  ];
  for (const [keys, min, max, decimals] of cases) {
    for (const key of keys.split(" ")) {
      const values = draw(key, v.number());
      for (const value of values) {
        assert(value >= min && value <= max, `${key}: ${value}`);
        assertEquals(value, Number(value.toFixed(decimals)), key);
      }
      assert(new Set(values).size > 3, `${key} lacks variety`);
      const whole = draw(key, v.pipe(v.number(), v.integer()));
      assert(whole.every(Number.isInteger), key);
    }
  }
  assert(draw("quantity", v.bigint()).every((n) => n >= 1n && n <= 10n));
});

test("semantics — a number without a known name has few decimals", () => {
  const free = draw("alpha", v.number());
  for (const value of free) {
    assert(Math.abs(value) <= 1000, `${value}`);
    assertEquals(value, Number(value.toFixed(2)));
  }
  const share = draw("alpha", v.pipe(v.number(), v.gtValue(0), v.maxValue(1)));
  for (const value of share) {
    assert(value > 0 && value <= 1 && String(value).length <= 6, `${value}`);
  }
  assertEquals(new Set([...free, ...share]).size, 50);
});

test("semantics — dates are past or to come, whatever they are written as", () => {
  const cases: [keys: string, from: number, to: number][] = [
    ["createdAt orderDate datePublication", -366, 0],
    ["birthDate dob dateNaissance", -80 * 366, -17 * 365],
    ["lastLoginAt", -31, 0],
    ["expiresAt dueDate dateEcheance scheduledAt", 0, 366],
  ];
  const kinds: v.GenericSchema<unknown, string | Date>[] = [
    v.date(),
    v.string(),
    v.pipe(v.string(), v.isoDate()),
    v.pipe(v.string(), v.isoTimestamp()),
    v.pipe(
      v.string(),
      v.isoTimestamp(),
      v.transform((text) => new Date(text)),
    ),
  ];
  for (const [keys, from, to] of cases) {
    for (const key of keys.split(" ")) {
      for (const schema of kinds) {
        for (const value of draw(key, schema)) {
          const days = (new Date(value).getTime() - NOW) / DAY;
          assert(days >= from && days <= to, `${key}: ${String(value)}`);
        }
      }
    }
  }
});

test("semantics — `name` depends on what bears it", () => {
  const name = v.object({ name: v.string() });
  const { company, products, author, plan, contact, item } =
    createMockGenerator(
      v.object({
        company: name,
        products: v.pipe(v.array(name), v.length(3)),
        author: name,
        plan: name,
        contact: v.object({ name: v.string(), email: v.string() }),
        item: v.object({ name: v.string(), sku: v.string() }),
      }),
      {
        faker: { seed: 5 },
        semantics: {
          company: () => "a company",
          productname: () => "a product",
          fullname: () => "a person",
        },
      },
    ).generate();
  assertEquals(company.name, "a company");
  assertEquals(
    products.map((one) => one.name),
    ["a product", "a product", "a product"],
  );
  assertEquals(author.name, "a person");
  assertEquals(contact.name, "a person");
  assertEquals(item.name, "a product");
  assert(LOOKS.words.test(plan.name), plan.name);
});

test("semantics — a state is one in an address only", () => {
  const states = createMockGenerator(
    v.object({ city: v.string(), state: v.string() }),
    { faker: { seed: 2 } },
  ).generateMany(20);
  const known = locales.en.location!.state as string[];
  assert(states.every(({ state }) => known.includes(state)));
  const other = draw("state", v.string());
  assert(!other.some((state) => known.includes(state)));
});

test("semantics — the constraints win, checks included", () => {
  const bounded = v.pipe(v.number(), v.minValue(2000), v.maxValue(3000));
  assert(draw("age", bounded).every((age) => age >= 2000 && age <= 3000));
  const steps = draw("price", v.pipe(v.number(), v.multipleOf(25)));
  assert(steps.every((price) => price % 25 === 0));
  // Never drawn from the name: it is given up rather than the value.
  const old = draw(
    "age",
    v.pipe(
      v.number(),
      v.check((age) => age > 100),
    ),
  );
  assert(old.every((age) => age > 100));
  const olds = draw(
    "ages",
    v.pipe(
      v.array(v.number()),
      v.everyItem((age) => age > 100),
    ),
  );
  assert(olds.flat().every((age) => age > 100));
  // More of them than there are names for.
  const [levels] = draw("levels", v.pipe(v.set(v.number()), v.minSize(40)));
  assert(levels!.size >= 40);
  assertEquals(draw("status", v.picklist(["a"]))[0], "a");
});

test("semantics — generators of the caller return the type of the field", () => {
  const schema = v.object({
    price: v.number(),
    total: v.bigint(),
    active: v.boolean(),
    since: v.date(),
    label: v.string(),
    small: v.object({ price: v.pipe(v.number(), v.maxValue(3)) }),
    written: v.object({ price: v.string() }),
  });
  const since = new Date(0);
  const value = createMockGenerator(schema, {
    faker: { seed: 1 },
    semantics: {
      price: () => 42,
      total: () => 7n,
      active: () => true,
      since: () => since,
      label: () => "text",
    },
  }).generate();
  assertEquals(
    [value.price, value.total, value.active, value.since, value.label],
    [42, 7n, true, since, "text"],
  );
  assert(value.small.price <= 3);
  // The caller's is for numbers: the built-in one still serves strings.
  assert(/^\d+\.\d\d$/.test(value.written.price), value.written.price);
});

test("semantics — a table made for strings alone is still accepted", () => {
  const table: Record<string, SemanticGenerator> = {
    ...DEFAULT_SEMANTICS,
    badge: () => "gold",
  };
  assertEquals(draw("badge", v.string(), { semantics: table })[0], "gold");
  // The built-in table spread into another one changes nothing.
  assertEquals(
    draw("price", v.number(), { semantics: { ...DEFAULT_SEMANTICS } }),
    draw("price", v.number()),
  );
});

test("semantics — a built-in key given anew also serves longer names", () => {
  const semantics = {
    email: () => "me",
    phone: undefined,
    badge: () => "gold",
    customerCity: () => "here",
  };
  const first = (key: string) => draw(key, v.string(), { semantics })[0]!;
  assertEquals(first("customerEmail"), "me");
  assertEquals(first("customer_city"), "here");
  assert(first("city") !== "here");
  assert(first("customerBadge") !== "gold");
  assert(/^[A-Za-z\d]{0,20}$/.test(first("contactPhone")));
});

test("semantics — false leaves nothing to the names", () => {
  const schema = v.object({
    a: v.object({ price: v.number(), birthDate: v.date(), title: v.string() }),
  });
  const plain = v.object({
    a: v.object({ x: v.number(), y: v.date(), z: v.string() }),
  });
  const options = { faker: { seed: 9 }, semantics: false } as const;
  const values = (one: { a: object }) => Object.values(one.a);
  assertEquals(
    createMockGenerator(schema, options).generateMany(5).map(values),
    createMockGenerator(plain, options).generateMany(5).map(values),
  );
});

test("semantics — every built-in key works in every locale", () => {
  const schema = v.object(
    Object.fromEntries(
      Object.keys(DEFAULT_SEMANTICS).map((key) => [
        key,
        v.object({ [key]: v.string() }),
      ]),
    ),
  );
  for (const locale of Object.values(locales)) {
    const value = createMockGenerator(schema, {
      faker: { locale, seed: 3 },
    }).generate();
    for (const [key, one] of Object.entries(value)) {
      assert(one[key] !== "" && !one[key]!.includes("undefined"), key);
    }
  }
});

test("semantics — numbers and dates are the same in every runtime", () => {
  const value = createMockGenerator(
    v.object({
      price: v.number(),
      rating: v.number(),
      createdAt: v.string(),
      alpha: v.number(),
    }),
    { faker: { seed: 42 } },
  ).generate();
  assertEquals(value, {
    price: 190.4,
    rating: 4.8,
    createdAt: "2024-09-25T04:16:00.949Z",
    alpha: 197.32,
  });
});

test("semantics — a word before it changes what a number or a text is", () => {
  const cases: [keys: string, min: number, max: number][] = [
    ["childAge childrenAges", 0, 17],
    ["nombreSalaries nombreEnfants", 1, 10],
    ["creditScore", 300, 850],
    ["hourlySalary", 12, 90],
    ["bodyTemperature", 36, 40],
    ["familySize partySize", 1, 10],
    ["shoeSize", 35, 47],
    ["numeroRue", 1, 200],
    ["vatRate", 0.02, 0.25],
  ];
  for (const [keys, min, max] of cases) {
    for (const key of keys.split(" ")) {
      for (const value of draw(key, v.number())) {
        assert(value >= min && value <= max, `${key}: ${value}`);
      }
    }
  }
  for (const key of ["skinColor", "eyeColor", "hairColor"]) {
    assert(draw(key, v.string()).every((color) => !color.startsWith("#")));
  }
  assert(draw("themeColor", v.string()).every((one) => one.startsWith("#")));
  assert(draw("numeroRue", v.string()).every((one) => /^\d+$/.test(one)));
  for (const key of ["bornOn", "neLe"]) {
    assert(draw(key, v.date()).every((one) => one.getUTCFullYear() < 2008));
  }
});

test("semantics — a country or a state takes the code that fits", () => {
  for (const size of [2, 3]) {
    const code = v.pipe(v.string(), v.length(size));
    for (const key of ["country", "countryCode", "pays"]) {
      const codes = draw(key, code);
      const known = base.location!.country_code!.map((one) =>
        size === 2 ? one.alpha2 : one.alpha3,
      );
      assert(
        codes.every((one) => known.includes(one)),
        `${key}: ${codes}`,
      );
    }
  }
  const states = draw("stateCode", v.string());
  assert(states.every((one) => /^[A-Z]{2}$/.test(one)));
});

test("semantics — an unknown name gets words, or characters for a code", () => {
  const words = /^[a-z]+( [a-z]+){0,2}$/;
  assert(draw("diagnosis", v.string()).every((one) => words.test(one)));
  for (const key of ["seatNumber", "fiscalIdentifier", "sessionNonce"]) {
    assert(
      draw(key, v.string()).every((one) => /^[A-Za-z\d]{8,20}$/.test(one)),
      key,
    );
  }
  for (const [min, max] of [
    [0, 1],
    [1, 3],
    [40, 45],
  ] as const) {
    const sized = v.pipe(v.string(), v.minLength(min), v.maxLength(max));
    for (const one of draw("diagnosis", sized)) {
      assert(one.length >= Math.max(1, min) && one.length <= max, one);
      assertEquals(one, one.trim());
    }
  }
  assert(
    draw("diagnosis", v.pipe(v.string(), v.maxLength(0))).every(
      (one) => one === "",
    ),
  );
  const distinct = v.pipe(v.set(v.pipe(v.string(), v.length(1))), v.size(30));
  assertEquals(draw("diagnosis", distinct)[0]!.size, 30);
});

test("semantics — an unknown number is negative only where asked for", () => {
  const values = draw("thickness", v.number());
  assert(values.every((one) => one >= 0));
  const signed = (schema: v.GenericSchema<number>, key: string) =>
    draw(key, schema).some((one) => (one as number) < 0);
  assert(signed(v.number(), "delta"));
  assert(signed(v.pipe(v.number(), v.minValue(-50)), "thickness"));
  assert(signed(v.pipe(v.number(), v.maxValue(-1)), "thickness"));
});

test("semantics — a maximum alone asks for no negative number", () => {
  const max = v.pipe(v.number(), v.maxValue(100));
  const fives = v.pipe(max, v.integer(), v.multipleOf(5));
  const cases: [key: string, schema: v.GenericSchema<number>][] = [
    ["price", max],
    ["thickness", max],
    ["thickness", fives],
  ];
  for (const [key, schema] of cases) {
    const values = draw(key, schema);
    assert(
      values.every((one) => one >= 0 && one <= 100),
      `${key}: ${values}`,
    );
  }
  assert(draw("delta", max).some((one) => one < 0));
  const below = v.pipe(
    v.number(),
    v.maxValue(100),
    v.check((n) => n < 0),
  );
  assert(draw("thickness", below).every((one) => one < 0));
  const plain = createMockGenerator(v.object({ price: max }), {
    faker: { seed: 1 },
    semantics: false,
  }).generateMany(20);
  assert(plain.some(({ price }) => price < 0));
});

test("semantics — a number written as a text follows its name", () => {
  const read = [
    v.pipe(v.string(), v.toNumber()),
    v.pipe(v.string(), v.decimal(), v.toNumber()),
    v.pipe(
      v.string(),
      v.transform((text) => Number(text)),
      v.number(),
    ),
  ];
  for (const schema of read) {
    const prices = draw("price", schema);
    assert(
      prices.every((one) => one >= 5 && one <= 500),
      `${prices}`,
    );
    assert(draw("thickness", schema).every((one) => one >= 0));
  }
  const capped = v.pipe(v.string(), v.toNumber(), v.maxValue(3));
  assert(draw("price", capped).every((one) => one >= 0 && one <= 3));
});

test("semantics — a text read as a boolean is true or false", () => {
  const read = [
    v.pipe(v.string(), v.toBoolean()),
    v.pipe(
      v.string(),
      v.transform((text) => text === "true"),
      v.boolean(),
    ),
  ];
  for (const schema of read) {
    assertEquals(new Set(draw("active", schema)).size, 2);
  }
});

test("semantics — years, crowds and goals are whole, a patient is warm", () => {
  for (const key of ["yearBuilt", "attendance", "homeScore"]) {
    const values = draw(key, v.number());
    assert(values.every(Number.isInteger), `${key}: ${values}`);
  }
  const { temperature } = createMockGenerator(
    v.object({ temperature: v.number(), heartRate: v.number() }),
    { faker: { seed: 1 } },
  ).generate();
  assert(temperature >= 36 && temperature <= 40, `${temperature}`);
});
