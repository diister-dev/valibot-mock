/**
 * How the name of an entry is read: its words, the known key they come down
 * to, and what the names around it add to the ones that say little alone.
 */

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

const setOf = (keys: string): ReadonlySet<string> => new Set(keys.split(" "));

/** Keys that mean something else, or nothing certain, after another word. */
const ALONE = setOf(
  "address adresse street login mail mobile portable poste position subject " +
    "objet content contenu body language langue lang location lieu",
);

/**
 * French nouns come before what tells them apart: `villeNaissance`. So does
 * `total`, before what it counts.
 */
const FIRST = setOf(
  "adresse ville pays telephone courriel prenom prix montant quantite nombre " +
    "numero date duree total",
);

/** Last words that make another thing of what comes before: `villeId`. */
const ABOUT = setOf(
  "id ids uuid type code count statut status verifie verifiee valide unite " +
    "format range devise ip mac",
);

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

/** Participles tell a past instant: `shippedAt`, `readAt`. */
const PARTICIPLE = /ed$|^(sent|paid|read|seen|begun|made|won|lost|held|built)$/;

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
  const endings = [last, ...singularsOf(last)];
  for (let from = 0; from < length; from++) {
    const start = words.slice(from, -1).join("");
    for (const ending of endings) {
      const key = start + ending;
      if (knows(key) && (from === 0 || !ALONE.has(key))) return key;
    }
  }
  if (isName(last)) return bearerOf(words[length - 2]) ?? "@name";
  if (last === "at" && PARTICIPLE.test(words[length - 2] ?? "")) {
    return "createdat";
  }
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

const LAST = "lastname surname familyname nomdefamille";
const FIRST_NAME = "firstname prenom givenname";
const PLACE =
  "city ville zipcode zip postalcode postcode codepostal street rue";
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
  hint("fullname", LAST),
  hint("lastname", FIRST_NAME),
  hint("company", COMPANY),
  hint("productname", PRODUCT),
];
/** Weaker than it: a company has an email address too. */
const NAME_BY_CONTACT = [
  hint("fullname", "email courriel phone telephone avatar password birthdate"),
];

const STATE = [hint("@state", PLACE)];
const TEAM = [hint("@team", `${FIRST_NAME} ${LAST} jobtitle hiredate`)];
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
  ["region", STATE],
  ["province", STATE],
  ["county", STATE],
  ["departement", STATE],
  ["department", TEAM],
  ["service", TEAM],
  ["line1", LINE],
  ["address1", LINE],
  ["line2", UNIT],
  ["address2", UNIT],
  ["addressline2", UNIT],
  ["title", [hint("", `${FIRST_NAME} ${LAST}`)]],
  ["total", TOTAL],
  // That of a language model is below 2.
  ["temperature", [hint("", "model maxtokens topp prompt messages")]],
  ["last4", DIGITS],
  ["cardlast4", DIGITS],
]);

/** Between a name and the known key found for it. */
const MEANS = "\u0000";

export function readKey(key: string): [name: string, known: string | null] {
  const at = key.indexOf(MEANS);
  return at < 0 ? [key, null] : [key.slice(0, at), key.slice(at + 1)];
}

/**
 * The keys the entries of an object are drawn under, given the key of the
 * entry around it: their names, along with what they mean when that depends
 * on where they are.
 */
export function keysOf(
  names: readonly string[],
): (around: string) => readonly string[] {
  const joined = names.map(joinedOf);
  const near = new Set(joined);
  let isOpen = false;
  const keys = names.map((name, index) => {
    const isBare = isName(joined[index]!);
    const plain = /\d/.test(name)
      ? name.toLowerCase().replace(/[^a-z\d]/g, "")
      : joined[index]!;
    const found = BY_ENTRIES.get(plain)?.find((one) => meets(one, near));
    if (found !== undefined) return name + MEANS + found.key;
    isOpen ||= isBare;
    return name;
  });
  if (!isOpen) return () => keys;
  const contact = NAME_BY_CONTACT.find((one) => meets(one, near))?.key;
  // An object is nearly always found under the same key.
  let last: { around: string; keys: readonly string[] } | undefined;
  return (around) => {
    if (last?.around !== around) {
      const bearer = bearerOf(wordsOf(readKey(around)[0]).at(-1)) ?? contact;
      last = {
        around,
        keys:
          bearer === undefined
            ? keys
            : keys.map((key) =>
                isName(joinedOf(key)) ? key + MEANS + bearer : key,
              ),
      };
    }
    return last.keys;
  };
}

function meets({ near }: Hint, names: ReadonlySet<string>): boolean {
  if (near === null) return true;
  for (const name of near) if (names.has(name)) return true;
  return false;
}
