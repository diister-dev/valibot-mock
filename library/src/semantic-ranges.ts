/** Realistic numbers and dates, and the ways to write a date. */
import type { Faker } from "@faker-js/faker";
import type { Limits } from "./leaf-number.ts";
import { intBetween, pickOne, randomOf } from "./random.ts";

/**
 * The type of value a field takes. That of a string is its format, or
 * "constrained" when it has to be something no name can tell.
 */
export type SemanticKind =
  | "string"
  | "url"
  | "iso_date"
  | "iso_date_time"
  | "iso_date_time_second"
  | "iso_timestamp"
  | "constrained"
  | "number"
  | "bigint"
  | "boolean"
  | "date";

/** Multiples of `step` in a range, a few values, or a year from now. */
export type NumberSense =
  | readonly [min: number, max: number, step: number]
  | { readonly among: readonly number[] }
  | { readonly years: readonly [from: number, to: number] };

/** In days from the reference date. */
export type TimeSense = readonly [from: number, to: number];

const CENT = 0.01;

/**
 * Where a word is used at several scales, the range is one that makes sense at
 * all of them: 0.35 is a rate, whether it is out of 1 or out of 100.
 */
export const NUMBERS: readonly [keys: string, sense: NumberSense][] = [
  ["id identifiant", [1, 1_000_000, 1]],
  ["age", [18, 80, 1]],
  // Money
  [
    "price amount cost fee subtotal unitprice prix montant tarif cout frais " +
      "soustotal prixunitaire balance solde",
    [5, 500, CENT],
  ],
  ["tax vat tva", [1, 100, CENT]],
  ["discount remise", [5, 50, 1]],
  ["salary salaire", [25_000, 120_000, 100]],
  ["revenue budget chiffreaffaires", [10_000, 1_000_000, 100]],
  ["cents centimes", [500, 50_000, 1]],
  // Quantities
  ["quantity qty quantite", [1, 10, 1]],
  ["stock inventory", [0, 200, 1]],
  ["count nombre", [0, 100, 1]],
  ["total", [1, 500, 1]],
  [
    "views vues likes downloads followers clicks shares visits impressions",
    [0, 10_000, 1],
  ],
  ["guests adults passengers voyageurs", [1, 6, 1]],
  ["bedrooms bathrooms rooms", [1, 5, 1]],
  ["capacity capacite", [10, 200, 1]],
  ["attempts retries tentatives", [0, 5, 1]],
  // Shares and marks
  [
    "percentage percent pourcentage humidity humidite battery batterylevel " +
      "progress progression score",
    [0, 100, 1],
  ],
  [
    "ratio taxrate vatrate interestrate conversionrate successrate errorrate " +
      "discountrate completionrate openrate clickrate growthrate tauxtva " +
      "tauxinteret tauxconversion exchangerate tauxchange",
    [0, 1, CENT],
  ],
  ["rating stars", [1, 5, 0.1]],
  // Time
  ["year annee", { years: [-10, 0] }],
  ["birthyear anneenaissance", { years: [-80, -18] }],
  ["expyear expiryyear expirationyear", { years: [1, 5] }],
  ["years annees yearsofexperience", [1, 30, 1]],
  ["month mois", [1, 12, 1]],
  ["day jour", [1, 28, 1]],
  // Whether weeks start at 0 or at 1, on Sunday or on Monday.
  ["dayofweek joursemaine", [1, 6, 1]],
  ["weeks semaines", [1, 12, 1]],
  ["hour heure", [0, 23, 1]],
  ["minute second", [0, 59, 1]],
  ["duration duree readingtime readtime", [1, 60, 1]],
  ["durationms latency latencyms elapsedms responsetimems", [10, 5_000, 1]],
  // Measures
  ["fontweight", { among: [400, 500, 600, 700] }],
  ["heartrate bpm", [50, 150, 1]],
  ["latitude lat", [-90, 90, 1e-5]],
  ["longitude lng lon", [-180, 180, 1e-5]],
  // Of either order: both are below 90.
  ["coordinates coords coordonnees", [-90, 90, 1e-5]],
  ["altitude elevation", [0, 3_000, 1]],
  ["weight poids distance speed vitesse", [0.5, 100, 0.1]],
  [
    "width height length depth largeur hauteur longueur profondeur size taille",
    [1, 200, 1],
  ],
  ["temperature", [-10, 35, 0.1]],
  ["filesize sizebytes bytes", [1_000, 5_000_000, 1]],
  // Ranks and technical numbers
  ["order ordre rank rang position index", [1, 20, 1]],
  ["priority level niveau version", [1, 5, 1]],
  ["page currentpage totalpages pagecount", [1, 10, 1]],
  ["pagesize perpage limit", { among: [10, 20, 25, 50, 100] }],
  ["offset", { among: [0, 10, 20, 50, 100] }],
  ["tokens", [10, 4_000, 1]],
  ["port", [1024, 65_535, 1]],
  ["statuscode", { among: [200, 201, 204, 400, 401, 404, 500] }],
];

const YEAR = 365;

export const TIMES: readonly [keys: string, sense: TimeSense][] = [
  [
    "createdat createdon datecreated creationdate creele datecreation updatedat " +
      "updatedon modifiedat modifiele misajourle datemodification lastmodified " +
      "date timestamp",
    [-YEAR, 0],
  ],
  [
    "birthdate dateofbirth dob birthday datenaissance datedenaissance",
    [-80 * YEAR, -18 * YEAR],
  ],
  [
    "hiredate hiredat joinedat joindate dateembauche membersince",
    [-10 * YEAR, -30],
  ],
  ["lastlogin lastloginat lastseen lastseenat lastactiveat", [-30, 0]],
  [
    "expiresat expireson expirydate expirationdate validuntil validto duedate " +
      "dueat deadline renewsat renewaldate nextbillingdate trialend trialendsat " +
      "scheduledat scheduledfor echeance dateecheance dateexpiration datelimite",
    [1, YEAR],
  ],
  ["startdate startat startsat datedebut checkin", [-90, 90]],
  ["enddate endat endsat datefin checkout", [91, YEAR]],
];

export const DAY = 86_400_000;

/** Share of a range that has to be left for it to say something. */
const TELLING = 0.2;

/**
 * Draws from the part of a range that is within the limits of the schema.
 * `undefined` when next to nothing is left of it: prices go from 5 to 500, but
 * not where the schema wants less than 6.
 */
export function drawNumber(
  sense: NumberSense,
  faker: Faker,
  limits?: Limits<number>,
): number | undefined {
  const random = randomOf(faker);
  if ("among" in sense) return pickOne(random, sense.among);
  if ("years" in sense) {
    const [from, to] = sense.years;
    const year = faker.defaultRefDate().getUTCFullYear();
    return year + intBetween(random, from, to);
  }
  const [min, max, step] = sense;
  let [low, high] = [min, max];
  if (limits !== undefined) {
    const { min: least = -Infinity, max: most = Infinity } = limits;
    low = Math.max(min, least);
    high = Math.min(max, most);
    const enough = TELLING * Math.min(max - min, most - least);
    // Written so that NaN is refused.
    if (!(high - low >= enough)) return undefined;
  }
  // Dividing gives the closest double to the decimal, multiplying may not.
  if (step < 1) {
    const parts = Math.round(1 / step);
    return (
      intBetween(random, Math.ceil(low * parts), Math.floor(high * parts)) /
      parts
    );
  }
  return (
    intBetween(random, Math.ceil(low / step), Math.floor(high / step)) * step
  );
}

export function drawTime([from, to]: TimeSense, faker: Faker): number {
  const now = faker.defaultRefDate().getTime();
  return now + intBetween(randomOf(faker), from * DAY, to * DAY);
}

/** Names of an instant rather than of a day. */
const INSTANT = /^(at|timestamp|datetime|le)$/;

/**
 * Writes a number or an instant as a kind of value, `undefined` where a name
 * made of `words` would not hold it.
 */
export function toKind(
  value: number | Date,
  kind: SemanticKind,
  words: readonly string[],
): unknown {
  if (typeof value === "number") {
    if (kind === "number") return value;
    return kind === "bigint" ? BigInt(Math.round(value)) : undefined;
  }
  if (kind === "date") return value;
  // 1970 and before, or past what a Date holds: left to the usual way.
  if (Number.isNaN(value.getTime())) return undefined;
  const isInstant = INSTANT.test(words.at(-1) ?? "");
  switch (kind) {
    case "number":
      return isInstant ? value.getTime() : undefined;
    case "bigint":
      return isInstant ? BigInt(value.getTime()) : undefined;
    case "string":
      return value.toISOString().slice(0, isInstant ? undefined : 10);
    case "iso_date":
      return value.toISOString().slice(0, 10);
    case "iso_date_time":
      return value.toISOString().slice(0, 16);
    case "iso_date_time_second":
      return value.toISOString().slice(0, 19);
    case "iso_timestamp":
      return value.toISOString();
    default:
      return undefined;
  }
}
