/**
 * What the name of a field says of its value. A plain `v.string()` tells
 * nothing, but its key often does: `firstname`, `email`, `createdAt`, `price`.
 *
 * This is the weakest hint there is: `resolve`, `fake()` and the validations
 * of the schema all win, and a value they refuse is not used. Everything goes
 * through the faker instance of the generator: the locale and the seed apply.
 */
import type { Faker } from "@faker-js/faker";
import type { Limits } from "./leaf-number.ts";
import { isFlag, keyOf, readKey, wordsOf } from "./semantic-names.ts";
import {
  drawNumber,
  drawTime,
  NUMBERS,
  type NumberSense,
  type SemanticKind,
  TIMES,
  type TimeSense,
  toKind,
} from "./semantic-ranges.ts";
import { characters, intBetween, pickOne, randomOf, uuid } from "./random.ts";

/** What a semantic generator may return. */
export type SemanticValue = string | number | bigint | boolean | Date;

/**
 * Draws a realistic value for a field, from its name. The value is used where
 * its type is the one the schema takes.
 */
export type SemanticGenerator<T extends SemanticValue = string> = (
  faker: Faker,
) => T;

/** Lowercase + strip every non-letter: `first_name`, `First-Name`, `firstName`
 *  all normalize to `firstname`. */
export function normalizeSemanticKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z]/g, "");
}

/** One generator under several keys, separated by spaces. */
type Row = [keys: string, generator: SemanticGenerator];

const LETTERS_AND_DIGITS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const code =
  (length: number): SemanticGenerator =>
  (f) =>
    characters(randomOf(f), length, LETTERS_AND_DIGITS);
const digits =
  (length: number): SemanticGenerator =>
  (f) =>
    characters(randomOf(f), length, "0123456789");
const noise =
  (length: number): SemanticGenerator =>
  (f) =>
    characters(randomOf(f), length);
const oneOf =
  (values: string): SemanticGenerator =>
  (f) =>
    pickOne(randomOf(f), values.split(" "));

/** Words of the locale. Faker's own `lorem` methods take ten times longer. */
function words(f: Faker, min: number, max: number): string {
  const { word } = f.definitions.lorem;
  const random = randomOf(f);
  let text = pickOne(random, word);
  for (let i = intBetween(random, min, max); i > 1; i--) {
    text += ` ${pickOne(random, word)}`;
  }
  return text;
}

/** Text that names something without pretending to know what. */
const phrase =
  (min: number, max: number): SemanticGenerator =>
  (f) => {
    const text = words(f, min, max);
    return text[0]!.toUpperCase() + text.slice(1);
  };
const label = phrase(2, 2);
const title = phrase(2, 5);
const sentence: SemanticGenerator = (f) => `${phrase(4, 9)(f)}.`;

/** Lowercase words joined by dashes; `undefined` without any Latin letter. */
export function slugOf(text: string): string | undefined {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .match(/[a-z\d]+/g)
    ?.join("-");
}

const image: SemanticGenerator = (f) => f.image.url();
const avatar: SemanticGenerator = (f) => f.image.avatar();

const TEXTS: readonly Row[] = [
  // People
  ["firstname givenname prenom", (f) => f.person.firstName()],
  ["middlename", (f) => f.person.middleName()],
  ["lastname surname familyname nomdefamille", (f) => f.person.lastName()],
  [
    "fullname nomcomplet author auteur cardholder accountholder titulaire",
    (f) => f.person.fullName(),
  ],
  ["username pseudo login", (f) => f.internet.username()],
  [
    "email mail emailaddress courriel adresseemail adressemail adressecourriel",
    (f) => f.internet.email(),
  ],
  [
    "phone telephone mobile phonenumber mobilenumber mobilephone tel fax " +
      "portable numerotelephone numerodetelephone",
    (f) => f.phone.number(),
  ],
  ["jobtitle position poste", (f) => f.person.jobTitle()],
  // Places
  [
    "city ville location lieu birthplace lieunaissance",
    (f) => f.location.city(),
  ],
  ["country pays", (f) => f.location.country()],
  ["countrycode codepays", (f) => f.location.countryCode()],
  [
    "address adresse street rue streetaddress addressline homeaddress " +
      "workaddress billingaddress shippingaddress deliveryaddress " +
      "mailingaddress postaladdress",
    (f) => f.location.streetAddress(),
  ],
  ["zipcode postalcode codepostal zip postcode", (f) => f.location.zipCode()],
  ["timezone fuseauhoraire", (f) => f.location.timeZone()],
  // Companies and products
  [
    "company entreprise organization organisation societe employer employeur " +
      "raisonsociale",
    (f) => f.company.name(),
  ],
  ["productname nomproduit", (f) => f.commerce.productName()],
  ["category categorie", (f) => f.commerce.department()],
  ["price amount prix montant", (f) => f.commerce.price()],
  ["sku", (f) => `${code(3)(f)}-${digits(5)(f)}`],
  ["barcode ean gtin codebarres", digits(13)],
  ["isbn", (f) => f.commerce.isbn()],
  // Prose
  [
    "description summary bio excerpt extrait message comment commentaire note " +
      "remark remarque feedback reason motif raison instructions",
    sentence,
  ],
  ["title titre headline subtitle soustitre subject objet caption", title],
  [
    "content contenu body",
    (f) => `${sentence(f)} ${sentence(f)} ${sentence(f)}`,
  ],
  ["question", (f) => `${title(f)}?`],
  ["tag keyword motcle", (f) => words(f, 1, 1)],
  [
    "slug",
    (f) =>
      slugOf(words(f, 3, 3)) ??
      characters(randomOf(f), 12, "abcdefghijklmnopqrstuvwxyz"),
  ],
  // The web
  ["website siteweb homepage url link href uri lien", (f) => f.internet.url()],
  [
    "image photo picture thumbnail logo banner coverimage imageurl imgurl " +
      "photourl pictureurl thumbnailurl logourl bannerurl coverurl",
    image,
  ],
  ["avatar avatarurl profilepicture photoprofil", avatar],
  ["ip ipaddress adresseip", (f) => f.internet.ipv4()],
  ["macaddress adressemac", (f) => f.internet.mac()],
  ["hostname domainname nomdedomaine", (f) => f.internet.domainName()],
  ["useragent", (f) => f.internet.userAgent()],
  ["password motdepasse", (f) => f.internet.password()],
  ["token apikey secret", noise(40)],
  [
    "hash passwordhash checksum",
    (f) => characters(randomOf(f), 64, "0123456789abcdef"),
  ],
  ["version", (f) => f.system.semver()],
  ["filename nomfichier", (f) => f.system.commonFileName()],
  ["mimetype", (f) => f.system.mimeType()],
  ["locale", oneOf("en-US en-GB fr-FR de-DE es-ES it-IT pt-BR nl-NL ja-JP")],
  [
    "language langue lang languagecode langcode codelangue",
    oneOf("en fr de es it pt nl ja"),
  ],
  ["color couleur", (f) => f.color.rgb()],
  // Money
  ["currency devise currencycode", (f) => f.finance.currencyCode()],
  ["siret", (f) => f.helpers.replaceCreditCardSymbols("#############L")],
  ["siren", (f) => f.helpers.replaceCreditCardSymbols("########L")],
  ["iban", (f) => f.finance.iban()],
  ["bic swift", (f) => f.finance.bic()],
  ["accountnumber", (f) => f.finance.accountNumber()],
  ["cardnumber creditcardnumber", (f) => f.finance.creditCardNumber()],
  // Identifiers: of no known format, but neither empty nor of three letters
  ["id identifiant", noise(20)],
  ["uuid guid", (f) => uuid(randomOf(f))],
  [
    "reference ref code numero ordernumber invoicenumber trackingnumber " +
      "bookingnumber ticketnumber customernumber serialnumber",
    code(8),
  ],
];

function readRows(rows: readonly Row[]): Record<string, SemanticGenerator> {
  return Object.fromEntries(
    rows.flatMap(([keys, generator]) =>
      keys.split(" ").map((key) => [key, generator]),
    ),
  );
}

/**
 * Built-in table for strings (normalized key → generator). Deliberately
 * conservative: only keys whose meaning is unambiguous across domains. Those
 * that depend on what holds them (`name`, `state`) are not in it: see
 * semantic-names.ts. Numbers and dates have tables of their own.
 */
export const DEFAULT_SEMANTICS: Readonly<Record<string, SemanticGenerator>> =
  readRows(TEXTS);

/** Senses {@link nameKey} gives to a name, which no key has by itself. */
const INTERNAL: readonly Row[] = [
  ["@name", label],
  ["@state", (f) => f.location.state()],
  ["@unit", (f) => f.location.secondaryAddress()],
  ["@team", (f) => f.person.jobArea()],
  ["@digits", digits(4)],
];

/** What a key means, by the type of the value. */
interface Sense {
  text?: SemanticGenerator;
  number?: NumberSense;
  time?: TimeSense;
}

/** Made on first use: a generator without semantics does without it. */
let vocabulary: Map<string, Sense> | undefined;

function readVocabulary(): Map<string, Sense> {
  const senses = new Map<string, Sense>();
  const add = (key: string, sense: Sense) =>
    senses.set(key, { ...senses.get(key), ...sense });
  for (const [key, text] of [
    ...Object.entries(DEFAULT_SEMANTICS),
    ...Object.entries(readRows(INTERNAL)),
  ]) {
    add(key, { text });
  }
  for (const [keys, number] of NUMBERS) {
    for (const key of keys.split(" ")) add(key, { number });
  }
  for (const [keys, time] of TIMES) {
    for (const key of keys.split(" ")) add(key, { time });
  }
  return senses;
}

/**
 * Draws a value of a kind; `undefined` when the name says nothing of values of
 * that kind, or of those within the limits.
 */
export type Meaning = (
  faker: Faker,
  kind: SemanticKind,
  limits?: Limits<number>,
) => unknown;

function express(
  { text, number, time }: Sense,
  words: readonly string[],
): Meaning {
  const isImage = text === image || text === avatar;
  const isText = text !== undefined && !isFlag(words);
  return (faker, kind, limits) => {
    if (isText && (kind === "string" || (isImage && kind === "url"))) {
      try {
        return text(faker);
      } catch {
        // Some locales have no states, or no postal codes.
        return undefined;
      }
    }
    if (number !== undefined && (kind === "number" || kind === "bigint")) {
      const value = drawNumber(number, faker, limits);
      return value === undefined ? undefined : toKind(value, kind, words);
    }
    return time && toKind(new Date(drawTime(time, faker)), kind, words);
  };
}

export interface SemanticTable {
  /** What an entry means, by its key: see `keysOf`. */
  get(key: string): Meaning | null;
  /** Whether that is what the caller decided. */
  isCustom(key: string): boolean;
}

type Custom = ReadonlyMap<string, SemanticGenerator<SemanticValue> | undefined>;

const NOTHING: Custom = new Map();
const defaults = createTable(NOTHING);

/**
 * The built-in table with the caller's on top, whose keys are normalized as
 * the entry keys are. A key set to `undefined` is taken out of the table.
 */
export function createSemanticTable(
  custom: Readonly<
    Record<string, SemanticGenerator<SemanticValue> | undefined>
  > = {},
): SemanticTable {
  const own = new Map<string, SemanticGenerator<SemanticValue> | undefined>();
  for (const [key, generator] of Object.entries(custom)) {
    const normalized = normalizeSemanticKey(key);
    // No entry is looked up by a key without a letter from a to z. The
    // built-in table spread into the caller's changes nothing.
    if (
      normalized !== "" &&
      (generator === undefined || generator !== DEFAULT_SEMANTICS[key])
    ) {
      own.set(normalized, generator && checked(key, generator));
    }
  }
  return own.size === 0 ? defaults : createTable(own);
}

/** Meanings kept by a table: schemas may be made without end. */
const MAX_KEPT = 4096;

interface Finding {
  meaning: Meaning | null;
  isCustom: boolean;
}

function createTable(custom: Custom): SemanticTable {
  const known = new Map<string, Finding>();
  const find = (key: string) => {
    let finding = known.get(key);
    if (finding === undefined) {
      finding = findMeaning(key, custom);
      if (known.size >= MAX_KEPT) known.clear();
      known.set(key, finding);
    }
    return finding;
  };
  return {
    get: (key) => find(key).meaning,
    isCustom: (key) => find(key).isCustom,
  };
}

/**
 * The caller's generator for this very name, or else for the built-in key the
 * name comes down to: one given for `email` serves `customerEmail` too.
 */
function findMeaning(key: string, custom: Custom): Finding {
  const senses = (vocabulary ??= readVocabulary());
  const [name, given] = readKey(key);
  const words = wordsOf(name);
  const found = given ?? keyOf(words, (one) => senses.has(one)) ?? "";
  const sense = senses.get(found);
  const builtIn = sense === undefined ? null : express(sense, words);
  const own = [normalizeSemanticKey(name), found].find((one) =>
    custom.has(one),
  );
  if (own === undefined) return { meaning: builtIn, isCustom: false };
  const generator = custom.get(own);
  return {
    meaning: generator === undefined ? null : preferring(generator, builtIn),
    isCustom: true,
  };
}

/** Formats are the schema's to tell: the caller's table is for plain types. */
function preferring(
  generator: SemanticGenerator<SemanticValue>,
  builtIn: Meaning | null,
): Meaning {
  return (faker, kind, limits) => {
    if (PLAIN_KINDS.has(kind)) {
      const value = generator(faker);
      const type = value instanceof Date ? "date" : typeof value;
      if (type === kind) return value;
    }
    // Made for a field of the same name and of another type.
    return builtIn === null ? undefined : builtIn(faker, kind, limits);
  };
}

const PLAIN_KINDS = new Set(["string", "number", "bigint", "boolean", "date"]);

/** Refuses what a generator without types may return. */
function checked(
  key: string,
  generator: SemanticGenerator<SemanticValue>,
): SemanticGenerator<SemanticValue> {
  return (faker) => {
    const value: unknown = generator(faker);
    const isUsable =
      typeof value === "number" || value instanceof Date
        ? !Number.isNaN(Number(value))
        : PLAIN_KINDS.has(typeof value);
    if (isUsable) return value as SemanticValue;
    const type = value === null ? "null" : typeof value;
    throw new TypeError(
      `the semantic generator "${key}" returned ${
        type === "object" || type === "number" ? String(value) : type
      } instead of a string, a number, a bigint, a boolean or a valid date`,
    );
  };
}
