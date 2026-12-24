/** Realistic numbers and dates, and the ways to write a date. */
import type { Faker } from "@faker-js/faker";
import { DAY, writeIso, YEAR } from "./dates.ts";
import type { Limits } from "./leaf-number.ts";
import { intBetween, pickOne, randomOf } from "./random.ts";
import { BIRTH, CREATED, UPDATED } from "./semantic-names.ts";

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

/**
 * What the schema leaves to a number, or to the length of a string: `usual` is
 * then the longest one drawn without being asked for more.
 */
export interface Room extends Limits<number> {
  usual?: number;
}

/** From the reference date. */
export type TimeSense = readonly [from: number, to: number];

const CENT = 0.01;

/**
 * Where a word is used at several scales, the range is one that makes sense at
 * all of them: 0.35 is a rate, whether it is out of 1 or out of 100.
 */
export const NUMBERS: readonly [keys: string, sense: NumberSense][] = [
  ["id identifiant", [1, 1_000_000, 1]],
  ["age", [18, 80, 1]],
  ["childage childrenage ageenfant", [0, 17, 1]],
  ["petage", [0, 15, 1]],
  // Money
  [
    "price amount cost fee subtotal unitprice prix montant tarif cout frais " +
      "soustotal prixunitaire balance solde",
    [5, 500, CENT],
  ],
  ["tax vat tva", [1, 100, CENT]],
  [
    "shipping shippingcost shippingfee deliveryfee fraislivraison fraisport " +
      "tip pourboire",
    [2, 30, CENT],
  ],
  ["rent loyer", [400, 3_000, 10]],
  ["discount remise", [5, 50, 1]],
  ["salary salaire", [25_000, 120_000, 100]],
  ["monthlysalary salairemensuel", [1_500, 8_000, 50]],
  [
    "hourlysalary hourlywage hourlyrate salairehoraire tauxhoraire",
    [12, 90, 0.5],
  ],
  ["revenue budget chiffreaffaires", [10_000, 1_000_000, 100]],
  ["cents centimes", [500, 50_000, 1]],
  // Quantities
  ["quantity qty quantite", [1, 10, 1]],
  ["stock inventory", [0, 200, 1]],
  ["count", [0, 100, 1]],
  ["nombre", [1, 10, 1]],
  ["total", [1, 500, 1]],
  [
    "views vues likes downloads followers clicks shares visits impressions",
    [0, 10_000, 1],
  ],
  ["guests adults passengers seats voyageurs adultes", [1, 6, 1]],
  ["children enfants", [0, 4, 1]],
  ["nights nuits", [1, 14, 1]],
  ["bedrooms bathrooms rooms chambres", [1, 5, 1]],
  ["familysize householdsize partysize groupsize teamsize", [1, 10, 1]],
  ["floor etage", [0, 10, 1]],
  ["capacity capacite", [10, 200, 1]],
  ["attendance attendees participants enrolled inscrits", [5, 200, 1]],
  ["attempts retries tentatives", [0, 5, 1]],
  // Shares and marks
  [
    "percentage percent pourcentage humidity humidite battery batterylevel " +
      "progress progression score",
    [0, 100, 1],
  ],
  [
    "ratio interestrate conversionrate successrate errorrate " +
      "discountrate completionrate openrate clickrate growthrate " +
      "tauxinteret tauxconversion exchangerate tauxchange",
    [0, 1, CENT],
  ],
  ["taxrate vatrate tauxtva", [0.02, 0.25, CENT]],
  ["creditscore", [300, 850, 1]],
  ["homescore awayscore goals buts", [0, 9, 1]],
  ["rating stars", [1, 5, 0.1]],
  // Time
  ["year annee", { years: [-10, 0] }],
  ["yearbuilt anneeconstruction", { years: [-60, 0] }],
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
  ["bodytemperature", [36, 40, 0.1]],
  ["shoesize pointure", [35, 47, 1]],
  ["streetnumber housenumber buildingnumber numerorue numerovoie", [1, 200, 1]],
  ["filesize sizebytes bytes", [1_000, 5_000_000, 1]],
  // Ranks and technical numbers
  ["order ordre rank rang position index", [1, 20, 1]],
  ["priority level niveau version", [1, 5, 1]],
  ["page currentpage totalpages pagecount", [1, 10, 1]],
  ["pagesize perpage limit", { among: [10, 20, 25, 50, 100] }],
  ["timezoneoffset utcoffset", { among: [-480, -300, 0, 60, 120, 330] }],
  ["offset", { among: [0, 10, 20, 50, 100] }],
  ["tokens", [10, 4_000, 1]],
  ["port", [1024, 65_535, 1]],
  ["statuscode", { among: [200, 201, 204, 400, 401, 404, 500] }],
];

export const TIMES: readonly [keys: string, sense: TimeSense][] = [
  [`${CREATED} ${UPDATED} date timestamp`, [-YEAR, 0]],
  [BIRTH, [-80 * YEAR, -18 * YEAR]],
  [
    "hiredate hiredat joinedat joindate dateembauche membersince",
    [-10 * YEAR, -30 * DAY],
  ],
  ["lastlogin lastloginat lastseen lastseenat lastactiveat", [-30 * DAY, 0]],
  [
    "expiresat expireson expirydate expirationdate validuntil validto duedate " +
      "dueat deadline renewsat renewaldate nextbillingdate trialend trialendsat " +
      "scheduledat scheduledfor echeance dateecheance dateexpiration datelimite",
    [DAY, YEAR],
  ],
  ["startdate startat startsat datedebut checkin", [-90 * DAY, 90 * DAY]],
  ["enddate endat endsat datefin checkout", [91 * DAY, YEAR]],
];

/** Share of a range that has to be left for it to say something. */
const TELLING = 0.2;

/**
 * Draws from the part of a range that is within the limits of the schema.
 * `undefined` when next to nothing is left of it: prices go from 5 to 500, but
 * not where the schema wants less than 6. A value `above` another one is drawn
 * however little is left.
 */
export function drawNumber(
  sense: NumberSense,
  faker: Faker,
  limits?: Room,
  above?: number,
): number | undefined {
  const random = randomOf(faker);
  const { min: least = -Infinity, max: most = Infinity } = limits ?? {};
  const floor = above === undefined ? least : Math.max(least, above);
  if ("among" in sense) {
    const left = sense.among.filter((one) => one >= floor && one <= most);
    return left.length === 0 ? undefined : pickOne(random, left);
  }
  let [min, max, step = 1] = "years" in sense ? sense.years : sense;
  if ("years" in sense) {
    const year = faker.defaultRefDate().getUTCFullYear();
    [min, max] = [year + min, year + max];
  }
  const low = Math.max(min, floor);
  const high = Math.min(max, most);
  // A maximum alone leaves what is above 0, not all there is below it.
  const lowest = Math.max(least, Math.min(0, min));
  const enough =
    above === undefined ? TELLING * Math.min(max - min, most - lowest) : 0;
  // Written so that NaN is refused.
  if (!(high - low >= enough)) return undefined;
  // Dividing gives the closest double to the decimal, multiplying may not.
  const parts = step < 1 ? Math.round(1 / step) : 1;
  const unit = step < 1 ? 1 : step;
  const first = Math.ceil((low * parts) / unit);
  const last = Math.floor((high * parts) / unit);
  return first > last
    ? undefined
    : (intBetween(random, first, last) * unit) / parts;
}

export function drawTime([from, to]: TimeSense, faker: Faker): number {
  const now = faker.defaultRefDate().getTime();
  return now + intBetween(randomOf(faker), from, to);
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
  if (kind === "number" || kind === "bigint") {
    return isInstant ? toKind(value.getTime(), kind, words) : undefined;
  }
  const usual = isInstant ? "iso_timestamp" : "iso_date";
  return writeIso(value, kind === "string" ? usual : kind);
}
