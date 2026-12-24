/**
 * What the name of a field says of its value. A plain `v.string()` tells
 * nothing, but its key often does: `firstname`, `email`, `createdAt`, `price`.
 *
 * This is the weakest hint there is: `resolve`, `fake()` and the validations
 * of the schema all win, and a value they refuse is not used. Everything goes
 * through the faker instance of the generator: the locale and the seed apply.
 */
import type { Faker } from "@faker-js/faker";
import * as fast from "./fast-values.ts";
import type { Limits } from "./leaf-number.ts";
import { isFlag, keyOf, type Naming, wordsOf } from "./semantic-names.ts";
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
import { characters, pickOne, randomOf, uuid } from "./random.ts";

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
  ["firstname givenname prenom", (f) => fast.firstName(f)],
  ["middlename", (f) => f.person.middleName()],
  ["lastname surname familyname nomdefamille", (f) => fast.lastName(f)],
  [
    "fullname nomcomplet author auteur cardholder accountholder titulaire",
    (f) => fast.fullName(f),
  ],
  ["username pseudo login", (f) => fast.username(f)],
  [
    "email mail emailaddress courriel adresseemail adressemail adressecourriel",
    (f) => fast.email(f),
  ],
  [
    "phone telephone mobile phonenumber mobilenumber mobilephone tel fax " +
      "portable numerotelephone numerodetelephone",
    (f) => fast.phoneNumber(f),
  ],
  ["jobtitle position poste", (f) => fast.jobTitle(f)],
  // Places
  ["city ville location lieu birthplace lieunaissance", (f) => fast.city(f)],
  ["country pays", (f) => f.location.country()],
  ["countrycode codepays", (f) => f.location.countryCode()],
  [
    "address adresse street rue streetaddress addressline homeaddress " +
      "workaddress billingaddress shippingaddress deliveryaddress " +
      "mailingaddress postaladdress",
    (f) => fast.streetAddress(f),
  ],
  ["zipcode postalcode codepostal zip postcode", (f) => fast.zipCode(f)],
  ["timezone fuseauhoraire", (f) => f.location.timeZone()],
  // Companies and products
  [
    "company entreprise organization organisation societe employer employeur " +
      "raisonsociale",
    (f) => fast.companyName(f),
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
    (f) => fast.sentence(f),
  ],
  [
    "title titre headline subtitle soustitre subject objet caption",
    (f) => fast.phrase(f, 2, 5),
  ],
  [
    "content contenu body",
    (f) => `${fast.sentence(f)} ${fast.sentence(f)} ${fast.sentence(f)}`,
  ],
  ["question", (f) => `${fast.phrase(f, 2, 5)}?`],
  ["tag keyword motcle", (f) => fast.words(f)],
  [
    "slug",
    (f) =>
      slugOf(fast.words(f, 3)) ??
      characters(randomOf(f), 12, "abcdefghijklmnopqrstuvwxyz"),
  ],
  // The web
  ["website siteweb homepage url link href uri lien", (f) => fast.url(f)],
  [
    "image photo picture thumbnail logo banner coverimage imageurl imgurl " +
      "photourl pictureurl thumbnailurl logourl bannerurl coverurl",
    image,
  ],
  ["avatar avatarurl profilepicture photoprofil", avatar],
  ["ip ipaddress adresseip", (f) => f.internet.ipv4()],
  ["macaddress adressemac", (f) => f.internet.mac()],
  ["hostname domainname nomdedomaine", (f) => fast.domainName(f)],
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
  ["color couleur", (f) => fast.rgb(f)],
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

/** What semantic-names.ts finds in a name, which no key says by itself. */
const INTERNAL: readonly Row[] = [
  // Names something without pretending to know what.
  ["@name", (f) => fast.phrase(f, 2, 2)],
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
  const add = <K extends keyof Sense>(
    kind: K,
    rows: readonly (readonly [keys: string, sense: Sense[K]])[],
  ) => {
    for (const [keys, meant] of rows) {
      for (const key of keys.split(" ")) {
        let sense = senses.get(key);
        if (sense === undefined) senses.set(key, (sense = {}));
        sense[kind] = meant;
      }
    }
  };
  add("text", TEXTS);
  add("text", INTERNAL);
  add("number", NUMBERS);
  add("time", TIMES);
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

/** An entry, as the values below it are told of it. */
export interface Key {
  readonly name: string;
  readonly meaning: Meaning | null;
  /** Whether the caller decided of the meaning. */
  readonly isCustom: boolean;
  /** What follows from the fields next to it, preferred to the meaning. */
  readonly linked: Meaning | null;
  /** The names of those fields. */
  readonly sources: readonly string[];
}

const createKey = (name: string): Key => ({
  name,
  meaning: null,
  isCustom: false,
  linked: null,
  sources: [],
});

/** That of what no entry holds. */
export const NO_KEY = createKey("");
/**
 * Names say nothing, here and below: the caller does without them, or a check
 * refuses what they suggest however often it is drawn.
 */
export const UNNAMED = createKey("");

/**
 * The key without what the entries next to it tell: that is for one value, and
 * the items of an array would all be the same.
 */
export function unlinked(key: Key): Key {
  return key.linked === null ? key : { ...key, linked: null, sources: [] };
}

export type SemanticTable = (naming: Naming) => Key;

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

function createTable(custom: Custom): SemanticTable {
  const known = new Map<string, Key>();
  return (naming) => {
    const id = `${naming.known}:${naming.name}`;
    let key = known.get(id);
    if (key === undefined) {
      key = findKey(naming, custom);
      if (known.size >= MAX_KEPT) known.clear();
      known.set(id, key);
    }
    return key;
  };
}

/**
 * The caller's generator for this very name, or else for the built-in key the
 * name comes down to: one given for `email` serves `customerEmail` too.
 */
function findKey({ name, known }: Naming, custom: Custom): Key {
  const senses = (vocabulary ??= readVocabulary());
  const words = wordsOf(name);
  const found = known ?? keyOf(words, (one) => senses.has(one)) ?? "";
  const sense = senses.get(found);
  const builtIn = sense === undefined ? null : express(sense, words);
  const own = [normalizeSemanticKey(name), found].find((one) =>
    custom.has(one),
  );
  if (own === undefined) return { ...createKey(name), meaning: builtIn };
  const generator = custom.get(own);
  return {
    ...createKey(name),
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
