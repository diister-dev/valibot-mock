/**
 * How the name of an entry is read: its words, the known key they come down
 * to, and what the names around it add to the ones that say little alone.
 */

import { setOf } from "./schema.ts";

/** Synonyms that several modules read, without separators. */
export const FIRST_NAME = "firstname prenom givenname";
export const LAST_NAME = "lastname surname familyname nomdefamille";
export const FULL_NAME = "fullname nomcomplet";
export const EMAIL =
  "email courriel mail emailaddress adresseemail adressemail adressecourriel";
export const USERNAME = "username pseudo";
export const BIRTH =
  "birthdate dateofbirth dob birthday datenaissance datedenaissance bornon " +
  "nele neele";
export const CREATED =
  "createdat createdon datecreated creationdate creele datecreation";
export const UPDATED =
  "updatedat updatedon modifiedat modifiele misajourle datemodification " +
  "lastmodified";

interface Name {
  readonly words: readonly string[];
  readonly joined: string;
}

const kept = new Map<string, Name>();
const MAX_KEPT = 4096;

function read(name: string): Name {
  let known = kept.get(name);
  if (known === undefined) {
    // Most names have none, and this takes long to be ready.
    const plain = /^[ -~]*$/.test(name)
      ? name
      : name.normalize("NFD").replace(/\p{M}/gu, "");
    const words = plain
      .replace(/([a-z\d])([A-Z])/g, "$1 $2")
      .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((word) => word !== "");
    known = { words, joined: words.join("") };
    if (kept.size >= MAX_KEPT) kept.clear();
    kept.set(name, known);
  }
  return known;
}

/** `shippingAddress_line2` → shipping, address, line. Accents are dropped. */
export function wordsOf(name: string): readonly string[] {
  return read(name).words;
}

/** `shippingAddress_line2` → `shippingaddressline`. */
export function joinedOf(name: string): string {
  return read(name).joined;
}

/**
 * Keys that mean something else after another word, `skinColor` or `ageLimit`,
 * unless it is one of these.
 */
const AFTER: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  [
    [
      "address adresse street rue login mail mobile portable poste position " +
        "subject objet content contenu body language langue lang location " +
        "lieu brand marque size taille floor etage region",
      "",
    ],
    ["age", "min max minimum maximum average user customer patient employee"],
    ["limit offset", "page query result item row"],
    ["level niveau", "difficulty access security risk"],
    ["temperature", "air room outdoor indoor outside ambient"],
    ["score", "test quiz exam quality risk average min max"],
    [
      "color couleur",
      "background border text primary secondary accent theme button font fill " +
        "stroke link hover",
    ],
    [
      "width height length depth weight poids",
      "min max total net gross image screen page item product package box",
    ],
  ].flatMap(([keys, words]) =>
    keys!.split(" ").map((key) => [key, setOf(words!)] as const),
  ),
);

/**
 * French nouns come before what tells them apart: `villeNaissance`. So do
 * `total`, before what it counts, and `amount`, before what is done with it.
 */
const FIRST = setOf(
  "adresse ville pays telephone courriel prenom prix montant quantite " +
    "numero date duree total amount",
);

/** Last words that make another thing of what comes before: `villeId`. */
const ABOUT = setOf(
  "id ids uuid type code count statut status verifie verifiee valide unite " +
    "unit currency tier label format range devise ip mac",
);

/** Words of a name that is most often one of many codes. */
const IDENTIFIER = setOf(
  "id identifier identifiant code key cle token ref reference hash number " +
    "numero num pin serial secret signature nonce digest checksum cursor nir " +
    "vin cvv cvc",
);

/** Whether a name suggests characters rather than words. */
export function isIdentifier(words: readonly string[]): boolean {
  const last = words.at(-1) ?? "";
  return (
    IDENTIFIER.has(words[0] ?? "") ||
    [last, ...singularsOf(last)].some((word) => IDENTIFIER.has(word))
  );
}

const SIGNED = setOf(
  "temperature latitude longitude lat lng lon altitude elevation coordinates " +
    "coords offset balance solde delta change diff difference variation " +
    "ecart growth profit gain margin x y z dx dy",
);

/** Whether a number of that name is as likely to be negative. */
export function isSigned(words: readonly string[]): boolean {
  return words.some((word) => SIGNED.has(word));
}

/** What bears a name, by the word before `name` or the entry around it. */
const NAMED = new Map(
  (
    [
      [
        "fullname",
        "person user customer client contact guest owner manager employee " +
          "member recipient sender patient student teacher driver passenger " +
          "traveler candidate applicant assignee reviewer buyer seller speaker " +
          "instructor doctor organizer attendee participant beneficiary holder " +
          "author creator editor writer billing utilisateur auteur responsable " +
          "salarie employe membre eleve professeur conducteur passager voyageur " +
          "destinataire expediteur candidat proprietaire titulaire acheteur " +
          "vendeur beneficiaire organisateur",
      ],
      [
        "company",
        "company organization organisation employer supplier vendor merchant " +
          "manufacturer business entreprise societe fournisseur fabricant " +
          "employeur",
      ],
      ["productname", "product produit"],
      ["country", "country pays"],
      ["city", "city ville"],
      ["category", "category categorie"],
      ["tag", "tag"],
      ["filename", "file fichier attachment"],
      ["hostname", "host domain"],
    ] as const
  ).flatMap(([key, bearers]) =>
    bearers.split(" ").map((bearer) => [bearer, key] as const),
  ),
);

/** Forms of a word without the mark of its plural. */
function singularsOf(word: string): string[] {
  if (!word.endsWith("s") || word.endsWith("ss")) return [];
  // French employees, not the plural of a salary.
  if (word === "salaries") return ["salarie"];
  const forms = [word.slice(0, -1)];
  if (word.endsWith("ies")) forms.push(`${word.slice(0, -3)}y`);
  if (word.endsWith("es")) forms.push(word.slice(0, -2));
  return forms;
}

function bearerOf(word: string | undefined): string | undefined {
  if (word === undefined) return undefined;
  for (const form of [word, ...singularsOf(word)]) {
    const key = NAMED.get(form);
    if (key !== undefined) return key;
  }
  return undefined;
}

const isName = (word: string) => word === "name" || word === "nom";

const PARTICIPLE = /ed$|^(sent|paid|read|seen|begun|made|won|lost|held|built)$/;
const EXPECTED = setOf("scheduled expected estimated planned");

/** Participles tell a past instant: `shippedAt`, `readAt`. */
export function isPast(words: readonly string[]): boolean {
  const [participle = "", at] = words.slice(-2);
  return (
    at === "at" && PARTICIPLE.test(participle) && !EXPECTED.has(participle)
  );
}

const COUNTED = setOf("nombre nb");

/**
 * The known key a name comes down to: the name itself, or its longest ending
 * that keeps its meaning after other words (`customerEmail`), or the French
 * noun it starts with.
 */
export function keyOf(
  words: readonly string[],
  knows: (key: string) => boolean,
): string | null {
  const { length } = words;
  if (length === 0) return null;
  const last = words[length - 1]!;
  // `nombreSalaries`, `numberOfGuests`: whatever they are.
  const isCounted =
    COUNTED.has(words[0]!) || (words[0] === "number" && words[1] === "of");
  if (isCounted && length > 1) return "nombre";
  const endings = [last, ...singularsOf(last)];
  for (let from = 0; from < length; from++) {
    const start = words.slice(from, -1).join("");
    for (const ending of endings) {
      const key = start + ending;
      const isKept =
        from === 0 || (AFTER.get(key)?.has(words[from - 1]!) ?? true);
      if (isKept && knows(key)) return key;
    }
  }
  if (isName(last)) return bearerOf(words[length - 2]) ?? "@name";
  if (isPast(words)) return "createdat";
  // `pricePerNight`, `ratingMax`.
  const end = EDGE.has(last) ? length - 1 : words.lastIndexOf("per");
  if (end > 0) return keyOf(words.slice(0, end), knows);
  const [first] = words;
  // `nomClient`, `nomDuProduit`.
  if (first === "nom" && !ABOUT.has(last)) return bearerOf(last) ?? "@name";
  return FIRST.has(first!) && !ABOUT.has(last) && knows(first!) ? first! : null;
}

/** Last words that say which one of several it is. */
const EDGE = setOf("min max minimum maximum average avg moyen moyenne");

/** Whether the name asks a question or gives an order: `hasPhone`. */
export function isFlag(words: readonly string[]): boolean {
  return words.length > 1 && FLAGS.has(words[0]!);
}
const FLAGS = setOf(
  "is has can should was will allow allows enable enabled show hide use send " +
    "require requires est",
);

/** What the entries next to a name say of it, the first match winning. */
interface Hint {
  /** Known key; `""`: the usual meaning would be wrong here. */
  key: string;
  /** One of these is next to it; `null`: whatever is. */
  near: ReadonlySet<string> | null;
}

const hint = (key: string, near?: string): Hint => ({
  key,
  near: near === undefined ? null : setOf(near),
});

const PLACE =
  "city ville zipcode zip postalcode postcode codepostal street rue country " +
  "pays countrycode";
const COMPANY =
  "siret siren vatnumber numerotva industry legalname raisonsociale " +
  "employeecount";
const PRODUCT =
  "sku barcode ean gtin stock brand marque unitprice prixunitaire";
const PAGES =
  "page currentpage pagesize perpage totalpages pagecount offset hasnext " +
  "hasmore nextcursor";
const MONEY =
  "price prix unitprice amount montant subtotal tax currency devise vat tva";

/** Stronger than the entry around the object. */
const NAME_BY_ENTRIES = [
  hint("fullname", LAST_NAME),
  hint("lastname", FIRST_NAME),
  hint("company", COMPANY),
  hint("productname", PRODUCT),
];
/** Weaker than it: a company has an email address too. */
const NAME_BY_CONTACT = [
  hint("fullname", `${EMAIL} phone telephone avatar password birthdate`),
];

const STATE = [hint("@state", PLACE)];
const TEAM = [hint("@team", `${FIRST_NAME} ${LAST_NAME} jobtitle hiredate`)];
const VITALS = "heartrate bloodpressure pulse respiratoryrate oxygensaturation";
const LINE = [hint("street", PLACE)];
const UNIT = [hint("@unit", PLACE)];
const DIGITS = [hint("@digits")];
const TOTAL = [hint("total", PAGES), hint("amount", MONEY)];

/** By name without separators; digits count here. */
const BY_ENTRIES: ReadonlyMap<string, readonly Hint[]> = new Map([
  ["name", NAME_BY_ENTRIES],
  ["nom", NAME_BY_ENTRIES],
  ["displayname", [...NAME_BY_ENTRIES, ...NAME_BY_CONTACT]],
  ["state", STATE],
  ["county", STATE],
  ["departement", STATE],
  ["department", TEAM],
  ["service", TEAM],
  ["line1", LINE],
  ["address1", LINE],
  ["line2", UNIT],
  ["address2", UNIT],
  ["addressline2", UNIT],
  ["title", [hint("", `${FIRST_NAME} ${LAST_NAME}`)]],
  ["total", TOTAL],
  [
    "temperature",
    [
      // That of a language model is below 2.
      hint("", "model maxtokens topp prompt messages"),
      hint("bodytemperature", VITALS),
    ],
  ],
  ["last4", DIGITS],
  ["cardlast4", DIGITS],
]);

/** The name of an entry, where it stands. */
export interface Naming {
  readonly name: string;
  /**
   * The known key it comes down to when that depends on what is around it;
   * `""`: none.
   */
  readonly known: string | null;
}

/** How the entries of an object are named, given the name of what holds it. */
export function namingsOf(
  names: readonly string[],
): (around: string) => readonly Naming[] {
  const joined = names.map(joinedOf);
  const near = new Set(joined);
  const namings = names.map((name, index): Naming => {
    const plain = /\d/.test(name)
      ? name.toLowerCase().replace(/[^a-z\d]/g, "")
      : joined[index]!;
    const found = BY_ENTRIES.get(plain)?.find((one) => meets(one, near));
    if (found !== undefined) return { name, known: found.key };
    return { name, known: null };
  });
  const isOpen = ({ name, known }: Naming) =>
    known === null && isName(joinedOf(name));
  if (!namings.some(isOpen)) return () => namings;
  const contact = NAME_BY_CONTACT.find((one) => meets(one, near))?.key;
  // An object is nearly always found under the same key.
  let last: { around: string; namings: readonly Naming[] } | undefined;
  return (around) => {
    if (last?.around !== around) {
      const bearer = bearerOf(wordsOf(around).at(-1)) ?? contact;
      last = {
        around,
        namings:
          bearer === undefined
            ? namings
            : namings.map((one) =>
                isOpen(one) ? { ...one, known: bearer } : one,
              ),
      };
    }
    return last.namings;
  };
}

function meets({ near }: Hint, names: ReadonlySet<string>): boolean {
  if (near === null) return true;
  for (const name of near) if (names.has(name)) return true;
  return false;
}
