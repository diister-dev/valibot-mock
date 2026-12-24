/**
 * Faker's costliest methods, made cheap: the names, places and addresses of
 * any locale. Each function returns what the faker method of its name would
 * have drawn in its place, but reads the data and the patterns of the locale
 * once instead of once per value.
 *
 * Everything is prepared on first use, and data of another shape than the
 * expected one, as a locale of the user's may have, is left to faker.
 */
import type {
  LocaleDefinition,
  PersonDefinition,
  PersonEntryDefinition,
} from "@faker-js/faker";
import { Faker } from "./faker.ts";
import { characters, intBetween, pickOne, randomOf } from "./random.ts";

/** Draws a text; `about` is what the faker method takes. */
type Draw<A = unknown> = (faker: Faker, about?: A) => string;

type Sex = "female" | "male";

interface Names {
  firstName?: string;
  lastName?: string;
}

/** `prepare`d once per locale; `own`, faker's method, where that fails. */
function perLocale<A = unknown>(
  own: Draw<A>,
  prepare: (locale: LocaleDefinition, faker: Faker) => Draw<A>,
): Draw<A> {
  const prepared = new WeakMap<LocaleDefinition, Draw<A>>();
  let lastFaker: Faker | undefined;
  let last = own;
  return (faker, about) => {
    if (faker !== lastFaker) {
      const locale = faker.rawDefinitions;
      let draw = prepared.get(locale);
      if (draw === undefined) {
        try {
          draw = prepare(locale, faker);
        } catch {
          draw = own;
        }
        prepared.set(locale, draw);
      }
      last = draw;
      lastFaker = faker;
    }
    return last(faker, about);
  };
}

/** Like faker, draws nothing when there is no choice. */
function choose<T>(faker: Faker, values: readonly T[]): T {
  return values.length === 1 ? values[0]! : pickOne(randomOf(faker), values);
}

function listOf<T>(data: string | readonly T[] | null | undefined) {
  if (!Array.isArray(data) || data.length === 0) {
    throw new TypeError("not a list");
  }
  return data as readonly T[];
}

function among(data: readonly string[] | null | undefined): Draw {
  const values = listOf(data);
  return (faker) => choose(faker, values);
}

function weighted<A>(
  data: PersonDefinition["name"],
  compile: (value: string) => Draw<A>,
): Draw<A> {
  const values = listOf(data);
  const draws = values.map(({ value }) => compile(value));
  const total = values.reduce((sum, { weight }) => sum + weight, 0);
  return (faker, about) => {
    const drawn = randomOf(faker)() * total;
    let index = 0;
    let sum = values[0]!.weight;
    while (drawn >= sum && index < draws.length - 1) {
      sum += values[++index]!.weight;
    }
    return draws[index]!(faker, about);
  };
}

/** From the names of one sex, now and then from those both sexes share. */
function bySex<T>(
  data: PersonEntryDefinition<T> | null | undefined,
  compile: (values: T[] | null | undefined) => Draw,
): Draw<Sex> {
  const { generic, female, male } = data!;
  const of = (own: T[] | null | undefined): Draw => {
    if (own == null) return compile(generic);
    if (generic == null) return compile(own);
    const draws = [compile(own), compile(generic)] as const;
    const weight = 3 * Math.sqrt(own.length);
    const total = weight + Math.sqrt(generic.length);
    return (faker) => draws[randomOf(faker)() * total < weight ? 0 : 1](faker);
  };
  const draws = { female: of(female), male: of(male) };
  return (faker, sex = choose(faker, SEXES)) => draws[sex](faker);
}

const SEXES = ["female", "male"] as const;

type Placeholders<A> = Readonly<Record<string, Draw<A>>>;

/**
 * What `faker.helpers.fake(patterns)` returns. The expressions between braces
 * are those of `known`, lists of the locale, or anything faker makes out.
 */
function template<A>(
  patterns: string | readonly string[] | null | undefined,
  known: Placeholders<A>,
  locale: LocaleDefinition,
  faker: Faker,
): Draw<A> {
  const draws = listOf(
    typeof patterns === "string" ? [patterns] : patterns,
  ).map((pattern): Draw<A> => {
    const parts = pattern.split(/\{\{([a-z].*?)\}\}/);
    const texts = parts.filter((_, index) => index % 2 === 0);
    const drawn = parts
      .filter((_, index) => index % 2 === 1)
      .map((expression) =>
        Object.hasOwn(known, expression)
          ? known[expression]!
          : evaluate(expression, locale, faker),
      );
    return (faker, about) => {
      let text = texts[0]!;
      for (let i = 0; i < drawn.length; i++) {
        text += drawn[i]!(faker, about) + texts[i + 1]!;
      }
      // The data of a locale may hold patterns too.
      return text.includes("{{") ? faker.helpers.fake(text) : text;
    };
  });
  return (faker, about) => choose(faker, draws)(faker, about);
}

function evaluate(
  expression: string,
  locale: LocaleDefinition,
  faker: Faker,
): Draw {
  const names = expression.split(".");
  const read = (from: any): unknown =>
    names.reduce((data, name) => data?.[name], from);
  const data = read(locale);
  // Of a list and a method with the same name, the method is meant.
  if (Array.isArray(data) && read(faker) === undefined) return among(data);
  // `number.int({"max": 9})`
  const call = /^(\w+)\.(\w+)\((.*)\)$/.exec(expression);
  if (call !== null) {
    const [, group, method, list] = call as unknown as string[];
    const values = JSON.parse(`[${list}]`);
    return (faker) => String((faker as any)[group!][method!](...values));
  }
  const pattern = `{{${expression}}}`;
  return (faker) => faker.helpers.fake(pattern);
}

/** `format`, each character that `marks` has drawn from the text it gives. */
function fill(
  faker: Faker,
  format: string,
  marks: Readonly<Record<string, string>>,
): string {
  const random = randomOf(faker);
  let text = "";
  for (let i = 0; i < format.length; i++) {
    const character = format[i]!;
    const alphabet = marks[character];
    text +=
      alphabet === undefined
        ? character
        : alphabet[Math.floor(random() * alphabet.length)]!;
  }
  return text;
}

const LOWERCASE = "abcdefghijklmnopqrstuvwxyz";

export const firstName: Draw<Sex> = perLocale(
  (faker, sex) => faker.person.firstName(sex),
  ({ person }) => bySex(person?.first_name, among),
);

export const lastName: Draw<Sex> = perLocale(
  (faker, sex) => faker.person.lastName(sex),
  (locale, faker) => {
    const { last_name_pattern: patterns, last_name: names } = locale.person!;
    if (patterns == null) return bySex(names, among);
    return bySex(patterns, (values) =>
      weighted(values, (value) => template(value, {}, locale, faker)),
    );
  },
);

const prefix: Draw<Sex> = perLocale(
  (faker, sex) => faker.person.prefix(sex),
  ({ person }) => bySex(person?.prefix, among),
);

const middleName: Draw<Sex> = perLocale(
  (faker, sex) => faker.person.middleName(sex),
  ({ person }) => bySex(person?.middle_name, among),
);

interface Person extends Names {
  sex?: Sex;
}

const PERSON: Placeholders<Person> = {
  "person.prefix": (faker, person) => prefix(faker, person!.sex),
  "person.firstName": (_, person) => person!.firstName!,
  "person.middleName": (faker, person) => middleName(faker, person!.sex),
  "person.lastName": (_, person) => person!.lastName!,
  "person.suffix": (faker) => faker.person.suffix(),
};

export const fullName: Draw<Person> = perLocale(
  (faker, person) => faker.person.fullName(person),
  (locale, faker) => {
    const draw = weighted(locale.person?.name, (value) =>
      template(value, PERSON, locale, faker),
    );
    return (faker, about = {}) => {
      const sex = about.sex ?? choose(faker, SEXES);
      const first = about.firstName ?? firstName(faker, sex);
      const last = about.lastName ?? lastName(faker, sex);
      return draw(faker, { sex, firstName: first, lastName: last });
    };
  },
);

/** `faker.<method>()`, a pattern that only refers to `known` and to data. */
function patterned(
  own: Draw,
  patternsOf: (
    locale: LocaleDefinition,
  ) => string | readonly string[] | null | undefined,
): Draw {
  return perLocale(own, (locale, faker) =>
    template(patternsOf(locale), KNOWN, locale, faker),
  );
}

export const jobTitle = patterned(
  (faker) => faker.person.jobTitle(),
  ({ person }) => person?.job_title_pattern,
);

export const city = patterned(
  (faker) => faker.location.city(),
  ({ location }) => location?.city_pattern,
);

const street = patterned(
  (faker) => faker.location.street(),
  ({ location }) => location?.street_pattern,
);

export const streetAddress = patterned(
  (faker) => faker.location.streetAddress(),
  ({ location }) => location?.street_address?.normal,
);

export const companyName = patterned(
  (faker) => faker.company.name(),
  ({ company }) => company?.name_pattern,
);

const DIGITS = "0123456789";

const buildingNumber = perLocale(
  (faker) => faker.location.buildingNumber(),
  ({ location }) => {
    // No number starts with a zero.
    const formats = listOf(location?.building_number).map((format) =>
      format.replace(/#+/g, (run) => `!${run.slice(1)}`),
    );
    const marks = { "!": "123456789", "#": DIGITS };
    return (faker) => fill(faker, choose(faker, formats), marks);
  },
);

export const zipCode = perLocale(
  (faker) => faker.location.zipCode(),
  ({ location }) => {
    const { postcode } = location!;
    const formats = listOf(
      typeof postcode === "string" ? [postcode] : postcode,
    );
    // Of a letter or a digit: no locale of faker's has any.
    if (formats.some((format) => format.includes("*"))) {
      throw new TypeError("not a format of digits and letters");
    }
    const marks = { "#": DIGITS, "?": LOWERCASE.toUpperCase() };
    return (faker) => fill(faker, choose(faker, formats), marks);
  },
);

export const phoneNumber = perLocale(
  (faker) => faker.phone.number(),
  ({ phone_number }) => {
    const formats = listOf(phone_number?.format?.human);
    const marks = { "!": "23456789", "#": DIGITS };
    return (faker) => fill(faker, choose(faker, formats), marks);
  },
);

const KNOWN: Placeholders<unknown> = {
  "person.firstName": (faker) => firstName(faker),
  "person.lastName": (faker) => lastName(faker),
  "person.jobDescriptor": perLocale(
    (faker) => faker.person.jobDescriptor(),
    ({ person }) => among(person?.job_descriptor),
  ),
  "person.jobArea": perLocale(
    (faker) => faker.person.jobArea(),
    ({ person }) => among(person?.job_area),
  ),
  "person.jobType": perLocale(
    (faker) => faker.person.jobType(),
    ({ person }) => among(person?.job_type),
  ),
  "location.buildingNumber": buildingNumber,
  "location.street": street,
  "location.city": city,
};

/** As many words as asked, separated by spaces. */
export const words: Draw<number> = perLocale(
  (faker, count) => faker.lorem.words(count),
  ({ lorem }) => {
    const known = listOf(lorem?.word);
    return (faker, count = 1) => {
      let text = choose(faker, known);
      for (let left = count; left > 1; left--) {
        text += ` ${choose(faker, known)}`;
      }
      return text;
    };
  },
);

/** Between `min` and `max` words, the first with a capital letter. */
export function phrase(faker: Faker, min: number, max: number): string {
  const count = intBetween(randomOf(faker), min, max);
  // Only that word is read: a text that is built bit by bit is slow to be.
  const first = words(faker, 1);
  const start = first[0]!.toUpperCase() + first.slice(1);
  return count > 1 ? `${start} ${words(faker, count - 1)}` : start;
}

export const sentence: Draw = (faker) => `${phrase(faker, 3, 10)}.`;

/** Leaves nothing to chance: its user names all are `<first>.<last>0`. */
let steady: Faker | undefined;
/** By character: as many as Unicode has at most. */
const latin = new Map<string, string>();

/** Faker's transliteration of one character. */
function toLatin(character: string): string {
  let text = latin.get(character);
  if (text === undefined) {
    steady ??= new Faker({
      locale: {},
      randomizer: { next: () => 0, seed: () => {} },
    });
    const username = steady.internet.username({
      firstName: character,
      lastName: "x",
    });
    text = username.slice(0, -".x0".length);
    latin.set(character, text);
  }
  return text;
}

export const username: Draw<Names> = (faker, names) => {
  const random = randomOf(faker);
  const first = names?.firstName ?? firstName(faker);
  const last = names?.lastName ?? lastName(faker);
  const separator = random() < 0.5 ? "." : "_";
  const number = intBetween(random, 0, 99);
  // Without the last name only where the caller did not ask for one.
  const kind = Math.floor(random() * (names?.lastName ? 2 : 3));
  const text =
    first + (kind < 2 ? separator + last : "") + (kind !== 1 ? number : "");
  if (/^[\x21-\x26\x28-\x7e]*$/.test(text)) return text;
  let ascii = "";
  for (const character of text.normalize("NFKD")) ascii += toLatin(character);
  return ascii;
};

export const email: Draw<Names> = perLocale(
  (faker, names) => faker.internet.email(names),
  ({ internet }) => {
    const provider = among(internet?.free_email);
    return (faker, names) => {
      const host = provider(faker);
      const name = username(faker, names);
      if (name.length <= 50 && /^[\w+-]+(?:\.[\w+-]+)*$/.test(name)) {
        return `${name}@${host}`;
      }
      const usual = name
        .replace(/[^\w.+-]+/g, "")
        .slice(0, 50)
        .replace(/\.{2,}/g, ".")
        .replace(/^\.|\.$/g, "");
      return `${usual}@${host}`;
    };
  },
);

/** The words fit for the name of a host; null when one that is not is drawn. */
function hostParts(
  data: readonly string[] | null | undefined,
): (faker: Faker) => string | null {
  const words = listOf(data).map((_, index) => index);
  const parts: (string | null)[] = [];
  return (faker) => {
    const index = choose(faker, words);
    let part = parts[index];
    if (part === undefined) {
      const slug = faker.helpers.slugify(data![index]!);
      part = /^[a-z][a-z-]*[a-z]$/i.test(slug) ? slug.toLowerCase() : null;
      parts[index] = part;
    }
    return part;
  };
}

export const domainName = perLocale(
  (faker) => faker.internet.domainName(),
  ({ word, lorem, internet }) => {
    const adjective = hostParts(word?.adjective);
    const noun = hostParts(word?.noun);
    const spare = hostParts(lorem?.word);
    const suffix = among(internet?.domain_suffix);
    // As faker does for want of Latin words, though not from the same draws.
    const letters = (faker: Faker) => {
      const random = randomOf(faker);
      return characters(random, intBetween(random, 4, 8), LOWERCASE);
    };
    const part = (from: typeof spare, faker: Faker) =>
      from(faker) ?? spare(faker) ?? letters(faker);
    return (faker) =>
      `${part(adjective, faker)}-${part(noun, faker)}.${suffix(faker)}`;
  },
);

export const url: Draw = (faker) => {
  const end = randomOf(faker)() < 0.5 ? "/" : "";
  return `https://${domainName(faker)}${end}`;
};

/** Not faker's draws: it favours the letters, by drawing them in both cases. */
export const rgb: Draw = (faker) =>
  `#${characters(randomOf(faker), 6, "0123456789abcdef")}`;
