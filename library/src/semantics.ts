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
import { PLAIN } from "./schema.ts";
import {
  EMAIL,
  FIRST_NAME,
  FULL_NAME,
  isFlag,
  isIdentifier,
  isSigned,
  keyOf,
  LAST_NAME,
  type Naming,
  USERNAME,
  wordsOf,
} from "./semantic-names.ts";
import {
  drawNumber,
  drawTime,
  NUMBERS,
  type NumberSense,
  type Room,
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

/** Draws a text, a shorter form of it where `room` asks for one. */
type DrawText = (faker: Faker, room?: Room) => string;

/** One generator under several keys, separated by spaces. */
type Row = [keys: string, draw: DrawText];

const LETTERS_AND_DIGITS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const code =
  (length: number): DrawText =>
  (f) =>
    characters(randomOf(f), length, LETTERS_AND_DIGITS);
const digits =
  (length: number): DrawText =>
  (f) =>
    characters(randomOf(f), length, "0123456789");
const noise =
  (length: number): DrawText =>
  (f) =>
    characters(randomOf(f), length);
const oneOf =
  (values: string): DrawText =>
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

/** Whether only a code of two or three letters fits. */
const isShort = (room?: Room) => (room?.max ?? Infinity) <= 3;
const countryCode: DrawText = (f, room) =>
  f.location.countryCode(room?.min === 3 ? "alpha-3" : "alpha-2");
const state: DrawText = (f, room) =>
  f.location.state({ abbreviated: isShort(room) });

const sex: DrawText = (f, room) => {
  const drawn = f.person.sexType();
  // `female` takes six letters.
  return (room?.max ?? 6) < 6 ? drawn[0]!.toUpperCase() : drawn;
};

const image: DrawText = (f) => f.image.url();
const avatar: DrawText = (f) => f.image.avatar();

const TEXTS: readonly Row[] = [
  // People
  [FIRST_NAME, (f) => fast.firstName(f)],
  ["middlename", (f) => f.person.middleName()],
  [LAST_NAME, (f) => fast.lastName(f)],
  [
    `${FULL_NAME} author auteur cardholder accountholder titulaire`,
    (f) => fast.fullName(f),
  ],
  [`${USERNAME} login`, (f) => fast.username(f)],
  [EMAIL, (f) => fast.email(f)],
  [
    "phone telephone mobile phonenumber mobilenumber mobilephone tel fax " +
      "portable numerotelephone numerodetelephone",
    (f) => fast.phoneNumber(f),
  ],
  ["gender sex sexe", sex],
  ["civilite honorific", (f) => f.person.prefix()],
  [
    "jobtitle position poste occupation profession metier",
    (f) => fast.jobTitle(f),
  ],
  // Places
  ["city ville location lieu birthplace lieunaissance", (f) => fast.city(f)],
  [
    "country pays",
    (f, room) => (isShort(room) ? countryCode(f, room) : f.location.country()),
  ],
  ["countrycode codepays payscode", countryCode],
  ["region province", state],
  ["statecode", (f) => f.location.state({ abbreviated: true })],
  [
    "streetnumber housenumber buildingnumber numerorue numerovoie",
    (f) => f.location.buildingNumber(),
  ],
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
      "raisonsociale brand marque",
    (f) => fast.companyName(f),
  ],
  [
    "industry",
    oneOf(
      "Healthcare Finance Retail Education Manufacturing Technology " +
        "Transport Energy Construction Hospitality",
    ),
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
  ["@state", state],
  ["@unit", (f) => f.location.secondaryAddress()],
  ["@team", (f) => f.person.jobArea()],
  ["@digits", digits(4)],
];

/** What a key means, by the type of the value. */
interface Sense {
  text?: DrawText;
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

/** What the name of an entry says of its value. */
export interface Meaning {
  /**
   * Draws a value of a kind, `above` another one if need be; `undefined` when
   * the name says nothing of values of that kind, or of those within `room`.
   */
  (faker: Faker, kind: SemanticKind, room?: Room, above?: number): unknown;
  /** Whether a number is negative only where the schema asks for it. */
  isPositive?: boolean;
}

/** Past this length, characters are as good a filling as words. */
const LONGEST = 1_000;

/** One to three words, or characters for what is most often an identifier. */
function neutral(
  faker: Faker,
  { min = 0, max = Infinity, usual = 20 }: Room,
  isCode: boolean,
): string | undefined {
  const random = randomOf(faker);
  const longest = Math.min(max, Math.max(min, usual));
  if (!(min <= longest) || min > LONGEST) return undefined;
  if (isCode) {
    const shortest = Math.max(min, Math.min(longest, 8));
    return characters(random, intBetween(random, shortest, longest));
  }
  let text = fast.words(faker, 1);
  let left = intBetween(random, 0, 2);
  while (left-- > 0 || text.length < min) {
    const longer = `${text} ${fast.words(faker, 1)}`;
    if (longer.length > longest && text.length >= min) break;
    text = longer;
  }
  // Without a space at the end, which `trim()` would take away.
  return text.length > longest
    ? text.slice(0, longest).replace(/ $/, "a")
    : text;
}

/** Draws of a text before its length is taken for wrong. */
const TEXT_ATTEMPTS = 4;

function express(
  { text, number, time }: Sense,
  words: readonly string[],
): Meaning {
  const isImage = text === image || text === avatar;
  const isFree = text === undefined || isFlag(words);
  const isCode = isIdentifier(words);
  const meaning: Meaning = (faker, kind, room = ANY, above) => {
    if (!isFree && (kind === "string" || (isImage && kind === "url"))) {
      const { min = 0, max = Infinity } = room;
      try {
        for (let attempt = 0; attempt < TEXT_ATTEMPTS; attempt++) {
          const drawn = text(faker, room);
          if (drawn.length >= min && drawn.length <= max) return drawn;
        }
      } catch {
        // Some locales have no states, or no postal codes.
      }
    } else if (number && (kind === "number" || kind === "bigint")) {
      const drawn = drawNumber(number, faker, room, above);
      return drawn === undefined ? undefined : toKind(drawn, kind, words);
    }
    if (time) return toKind(new Date(drawTime(time, faker)), kind, words);
    return kind === "string" ? neutral(faker, room, isCode) : undefined;
  };
  meaning.isPositive = !isSigned(words);
  return meaning;
}

const ANY: Room = { min: undefined, max: undefined };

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

type Custom = Map<string, SemanticGenerator<SemanticValue> | undefined>;

const defaults = createTable(new Map());

/**
 * The built-in table with the caller's on top, whose keys are normalized as
 * the entry keys are. A key set to `undefined` is taken out of the table.
 */
export function createSemanticTable(
  custom: Readonly<
    Record<string, SemanticGenerator<SemanticValue> | undefined>
  > = {},
): SemanticTable {
  const own: Custom = new Map();
  for (const [key, generator] of Object.entries(custom)) {
    const normalized = normalizeSemanticKey(key);
    // No entry is looked up by a key without a letter from a to z. The
    // built-in table spread into the caller's changes nothing.
    if (
      normalized !== "" &&
      (generator === undefined || generator !== DEFAULT_SEMANTICS[key])
    ) {
      own.set(normalized, generator);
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
  if (name === "") return NO_KEY;
  const senses = (vocabulary ??= readVocabulary());
  const words = wordsOf(name);
  const found = known ?? keyOf(words, (one) => senses.has(one)) ?? "";
  const own = [normalizeSemanticKey(name), found].find((one) =>
    custom.has(one),
  );
  const generator = own === undefined ? undefined : custom.get(own);
  // Taken out of the table, a key says no more than an unknown one.
  const isRemoved = own !== undefined && generator === undefined;
  const builtIn = express((!isRemoved && senses.get(found)) || {}, words);
  return {
    ...createKey(name),
    meaning: generator ? preferring(generator, own!, builtIn) : builtIn,
    isCustom: own !== undefined,
  };
}

/**
 * What the caller's generator returns, where it is of the type of the field.
 * Formats are the schema's to tell: it is for plain types.
 */
function preferring(
  generator: SemanticGenerator<SemanticValue>,
  key: string,
  builtIn: Meaning,
): Meaning {
  const meaning: Meaning = (faker, kind, room, above) => {
    if (PLAIN.has(kind)) {
      const value: unknown = generator(faker);
      const type = value instanceof Date ? "date" : typeof value;
      const isNumeric = type === "number" || type === "date";
      if (!PLAIN.has(type) || (isNumeric && Number.isNaN(Number(value)))) {
        throw new TypeError(
          `the semantic generator "${key}" returned ${
            isNumeric || value === null ? String(value) : type
          } instead of a string, a number, a bigint, a boolean or a valid date`,
        );
      }
      if (type === kind) return value;
    }
    // Made for a field of the same name and of another type.
    return builtIn(faker, kind, room, above);
  };
  meaning.isPositive = builtIn.isPositive!;
  return meaning;
}
