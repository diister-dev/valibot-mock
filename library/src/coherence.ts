/**
 * Fields of one object that follow from others: an email address from the
 * name, an end from its start, a total from what it adds up.
 *
 * What follows is only suggested to a field, which is drawn after those it
 * depends on. It is drawn the usual way when the schema refuses the
 * suggestion, and `fake()` and `resolve` are asked first as ever.
 */
import type { Faker } from "@faker-js/faker";
import { DAY, MEAN_YEAR, readIso } from "./dates.ts";
import * as fast from "./fast-values.ts";
import { intBetween, pickOne, randomOf } from "./random.ts";
import {
  BIRTH,
  CREATED,
  EMAIL,
  FIRST_NAME,
  FULL_NAME,
  isPast,
  joinedOf,
  LAST_NAME,
  type Naming,
  namingsOf,
  UPDATED,
  USERNAME,
  wordsOf,
} from "./semantic-names.ts";
import { setOf } from "./schema.ts";
import { type Room, toKind } from "./semantic-ranges.ts";
import {
  type Key,
  type Meaning,
  type SemanticTable,
  slugOf,
  UNNAMED,
} from "./semantics.ts";

/**
 * The value of a field given those of its sources, or `undefined` when they
 * are not what their names say.
 */
type Derive = (sources: readonly unknown[], context: Context) => unknown;

interface Context {
  faker: Faker;
  /** What the schema leaves to the field. */
  room: Room | undefined;
  /** What its name alone suggests, not lower than a number. */
  above(low: number): unknown;
}

type Rule = readonly [
  /** Names of the field, without separators. */
  target: string,
  /**
   * Names of each source, the preferred ones first. Those that start with `?`
   * may be missing, and `*` stands for every one there is.
   */
  sources: readonly string[],
  derive: Derive,
];

/** Among names, any field that `isPast`. */
const PAST = "@past";

const areTexts = (values: readonly unknown[]): values is string[] =>
  values.every((value) => typeof value === "string" && value !== "");

/** Titles and suffixes around a full name: `Mr.`, `III`, `PhD`. */
const AROUND_NAME = /^(\S+\.|I{1,3}|IV|V|MD|DDS|DVM|PhD)$/;

/** Draws from a first and a last name, or from both in one text. */
const fromName =
  (draw: typeof fast.email): Derive =>
  (sources, { faker }) => {
    if (!areTexts(sources)) return undefined;
    const names = sources
      .flatMap((source) => source.split(/\s+/))
      .filter((name) => !AROUND_NAME.test(name));
    if (names.length < 2) return undefined;
    return draw(faker, {
      firstName: names[0]!,
      lastName: names.at(-1)!,
    });
  };

const fullName: Derive = (sources, { faker }) => {
  if (!areTexts(sources)) return undefined;
  const [firstName, lastName] = sources as [string, string];
  return fast.fullName(faker, { firstName, lastName });
};

const slug: Derive = ([title]) =>
  typeof title === "string" ? slugOf(title) : undefined;

/** The instant a date, an ISO text or an epoch in milliseconds stands for. */
function instantOf(value: unknown): number | undefined {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value > 1e11 ? value : undefined;
  return typeof value === "string" ? readIso(value) : undefined;
}

/** Between the latest source and the reference date, or soon after it. */
const since =
  (delay = 0): Derive =>
  (sources, { faker }) => {
    const instants = sources
      .map(instantOf)
      .filter((instant) => instant !== undefined);
    if (instants.length === 0) return undefined;
    const from = Math.max(...instants) + delay;
    const now = faker.defaultRefDate().getTime();
    const to = from < now ? now : from + 7 * DAY;
    return new Date(intBetween(randomOf(faker), from, to));
  };

const later =
  (min: number, max: number, unit: number): Derive =>
  ([source], { faker }) => {
    const from = instantOf(source);
    return from === undefined
      ? undefined
      : new Date(from + intBetween(randomOf(faker), min, max) * unit);
  };

const days = (min: number, max: number) => later(min, max, DAY);

/** A date some days later, or a number that is not lower. */
const above: Derive = ([source], context) => {
  if (instantOf(source) !== undefined) return days(1, 14)([source], context);
  if (typeof source !== "number" && typeof source !== "bigint") {
    return undefined;
  }
  const low = Number(source);
  const usual = context.above(low);
  if (usual !== undefined) return Number(usual);
  const most = context.room?.max ?? low + Math.max(10, Math.abs(low));
  const parts = Number.isInteger(low) ? 1 : 100;
  const steps = Math.max(1, Math.floor((most - low) * parts));
  const value = low + intBetween(randomOf(context.faker), 1, steps) / parts;
  return Math.min(most, Math.round(value * parts) / parts);
};

/** Between two numbers, or between 0 and the only one. */
const within: Derive = (sources, { faker }) => {
  const [low, high] = sources.length > 1 ? sources : [0, sources[0]];
  if (typeof low !== "number" || typeof high !== "number") return undefined;
  const parts = Number.isInteger(low) && Number.isInteger(high) ? 1 : 100;
  const [first, last] = [Math.ceil(low * parts), Math.floor(high * parts)];
  return first > last
    ? undefined
    : intBetween(randomOf(faker), first, last) / parts;
};

/** Counted since the source, or from the first one to the second one. */
const elapsed =
  (unit: number): Derive =>
  (sources, { faker }) => {
    const [from, to = faker.defaultRefDate().getTime()] =
      sources.map(instantOf);
    if (from === undefined || sources.includes(undefined)) return undefined;
    return Math.max(0, Math.floor((to - from) / unit));
  };

/** Amounts are in cents at the finest: 0.1 + 0.2 is 0.3. */
const cents = (value: number) => Math.round(value * 100) / 100;

/** What the lines of an order come to, `undefined` for any other list. */
function sumOf(lines: readonly unknown[]): number | undefined {
  let sum = 0;
  for (const line of lines) {
    if (typeof line !== "object" || line === null) return undefined;
    const numbers = new Map(
      Object.entries(line).map(([name, value]) => [joinedOf(name), value]),
    );
    const find = (names: ReadonlySet<string>) => {
      for (const name of names) {
        const value: unknown = numbers.get(name);
        if (typeof value === "number") return value;
      }
      return undefined;
    };
    const amount = find(LINE_AMOUNTS);
    const [quantity, price] = [find(QUANTITIES), find(PRICES)];
    if (amount !== undefined) sum += amount;
    else if (quantity !== undefined && price !== undefined) {
      sum += cents(quantity * price);
    } else return undefined;
  }
  return cents(sum);
}

/**
 * Computed from numbers alone, a list of lines being what they come to. The
 * parameters a formula names are needed, the rest of them count for 0 when
 * missing.
 */
const compute =
  (formula: (...numbers: number[]) => number | boolean): Derive =>
  (sources) => {
    const numbers = sources.map((one, index) => {
      if (Array.isArray(one)) return sumOf(one);
      return index < formula.length ? one : (one ?? 0);
    });
    return numbers.every((one) => typeof one === "number")
      ? formula(...numbers)
      : undefined;
  };

/** A rate is out of 1 or out of 100. */
const share = (rate: number) => (rate > 1 ? rate / 100 : rate);

const bill = (
  net: number,
  ...[tax = 0, rate = 0, shipping = 0, reduction = 0]: number[]
) =>
  cents(
    net +
      (tax || net * share(rate)) +
      shipping -
      // What exceeds the amount cannot be one: it is a percentage.
      (reduction > net ? (net * reduction) / 100 : reduction),
  );

const RATES = [0.055, 0.1, 0.2];

/** A plausible tax on the amount computed. */
const taxOn =
  (formula: (...numbers: number[]) => number): Derive =>
  (sources, context) => {
    const net = compute(formula)(sources, context);
    return typeof net === "number"
      ? cents(net * pickOne(randomOf(context.faker), RATES))
      : undefined;
  };

/** One of the pages counted by the formula. */
const pageOf =
  (count: (...numbers: number[]) => number): Derive =>
  (sources, context) => {
    const pages = compute(count)(sources, context);
    return typeof pages === "number"
      ? intBetween(randomOf(context.faker), 1, Math.max(1, pages))
      : undefined;
  };

const pagesOf = (total: number, size: number) =>
  size > 0 ? Math.ceil(total / size) : 0;

/** The code of the same country, as long as the schema wants it. */
const sameCountry: Derive = ([code], { faker, room }) => {
  const codes = faker.rawDefinitions.location?.country_code;
  const known = codes?.find(
    ({ alpha2, alpha3 }) => code === alpha2 || code === alpha3,
  );
  return room?.min === 3 ? known?.alpha3 : known?.alpha2;
};

/** The first name of someone whose sex is told, in a word or by a title. */
const firstNameOf: Derive = ([told], { faker }) => {
  const sex = /^(?:(f|mrs|ms|mme|mlle|miss)|(m|h))/i.exec(String(told));
  return sex ? fast.firstName(faker, sex[1] ? "female" : "male") : undefined;
};

const FULL = `${FULL_NAME} name nom displayname`;
const LAST = `${LAST_NAME} nom`;
const ISSUED =
  "issuedat issuedate issuedon invoicedate dateemission datefacture";
const ORDERED = "orderedat orderdate placedat datecommande";
const SHIPPED = "shippedat dateexpedition";
/** What happens to something, where the name is not one that `isPast`. */
const EVENTS =
  "publieele datepublication supprimele archivele annulele valideele " +
  "lastlogin lastseen lastloginat lastactiveat";
const PAID = "paidat paymentdate datepaiement";
const TOTAL =
  "total totalamount totalprice linetotal grandtotal montanttotal prixtotal " +
  "montantttc totalttc";
const LINES =
  "items lines lineitems orderitems orderlines invoicelines invoiceitems " +
  "cartitems products articles lignes";
const SUBTOTAL = "subtotal soustotal montantht totalht";
const AMOUNT = "amount montant";
/** What a bill is made on. */
const NET = `${SUBTOTAL} ${LINES}`;
const QUANTITY = "quantity qty quantite nights nuits";
const PRICE = "unitprice prixunitaire pricepernight prixparnuit price prix";
const RATE = "taxrate vatrate tauxtva";
const LINE_AMOUNTS = setOf(`${TOTAL} ${SUBTOTAL} ${AMOUNT}`);
const QUANTITIES = setOf(QUANTITY);
const PRICES = setOf(PRICE);
const TAX =
  "tax taxes taxe totaltax taxamount vat vatamount tva montanttva montanttaxes";
const ADDED = [
  `?${TAX}`,
  `?${RATE}`,
  "?shipping shippingcost shippingfee deliveryfee fraislivraison fraisport",
  "?discount discountamount remise",
];
const COUNT = "total totalitems totalcount totalresults totalrecords";
const PAGE_COUNT = "totalpages pagecount";
const PAGE_SIZE = "pagesize perpage itemsperpage limit";
const PAGE = "page currentpage pagenumber";
const COUNTRY = "country pays";
const COUNTRY_CODE = "countrycode codepays payscode";
const HIRED = "hiredate hiredat joinedat dateembauche";
/** Nights are counted between days, whatever the hour. */
const ARRIVAL = "checkin checkindate startdate arrivaldate datearrivee";
const LEAVING = "checkout checkoutdate enddate departuredate datedepart";

/** Of the rules for a field, the first whose sources are there applies. */
const RULES: readonly Rule[] = [
  [FIRST_NAME, ["gender sex civilite sexe"], firstNameOf],
  [FULL, [FIRST_NAME, LAST], fullName],
  [EMAIL, [FIRST_NAME, LAST], fromName(fast.email)],
  [EMAIL, [FULL], fromName(fast.email)],
  [USERNAME, [FIRST_NAME, LAST], fromName(fast.username)],
  [USERNAME, [FULL], fromName(fast.username)],
  ["slug", ["title titre name nom"], slug],
  ["confirmpassword passwordconfirmation", ["password"], ([same]) => same],
  ["age", [BIRTH], elapsed(MEAN_YEAR)],
  [HIRED, [BIRTH], since(18 * MEAN_YEAR)],
  ["terminationdate terminatedat datedepart", [HIRED], since()],
  // The last change is the last thing that happened.
  [UPDATED, [`*${CREATED} ${PAST} ${EVENTS}`], since()],
  [PAID, [`${ISSUED} ${ORDERED} ${CREATED}`], since()],
  [SHIPPED, [`${PAID} ${ORDERED} ${CREATED}`], since()],
  ["deliveredat datelivraison", [`${SHIPPED} ${ORDERED} ${CREATED}`], since()],
  ["refundedat", [`${PAID} ${ORDERED} ${CREATED}`], since()],
  [`${PAST} ${EVENTS}`, [`startedat ${CREATED}`], since()],
  [
    "duedate dueat dateecheance echeance",
    [`${ISSUED} ${CREATED}`],
    days(15, 60),
  ],
  [PAGE_COUNT, [COUNT, PAGE_SIZE], compute(pagesOf)],
  [PAGE, [PAGE_COUNT], pageOf((pages) => pages)],
  [PAGE, [COUNT, PAGE_SIZE], pageOf(pagesOf)],
  [
    "hasnext hasnextpage hasmore",
    [PAGE, PAGE_COUNT],
    compute((page, pages) => page < pages),
  ],
  [
    "hasnext hasnextpage hasmore",
    ["offset", PAGE_SIZE, COUNT],
    compute((offset, size, total) => offset + size < total),
  ],
  [
    "hasprevious hasprev haspreviouspage hasprevpage",
    [PAGE],
    compute((page) => page > 1),
  ],
  ["nights nuits", [ARRIVAL, LEAVING], elapsed(DAY)],
  ["departuredate datedepart", ["arrivaldate datearrivee"], days(1, 14)],
  [
    "arrivaltime arrivalat arrivesat heurearrivee",
    ["departuretime departureat departsat heuredepart"],
    later(1, 12, DAY / 24),
  ],
  [
    "dischargedate dischargedat datesortie",
    ["admissiondate admittedat dateadmission dateentree"],
    days(1, 14),
  ],
  [COUNTRY_CODE, [COUNTRY], sameCountry],
  ["score", ["minscore scoremin", "maxscore scoremax"], within],
  ["score", ["maxscore scoremax"], within],
  [
    "enrolled booked registered attendees attendance participants inscrits",
    ["capacity maxcapacity maxattendees maxparticipants capacite"],
    within,
  ],
  [
    "compareatprice originalprice regularprice listprice prixbarre",
    ["price saleprice prix"],
    above,
  ],
  // The items of a page, that `total` counts.
  [TOTAL, [`${PAGE_SIZE} ${PAGE} ${PAGE_COUNT}`], () => undefined],
  [TOTAL, [NET, ...ADDED], compute(bill)],
  [
    TOTAL,
    [QUANTITY, PRICE, ...ADDED],
    compute((quantity, price, ...added) => bill(quantity * price, ...added)),
  ],
  [SUBTOTAL, [LINES], compute((net) => net)],
  [`${SUBTOTAL} ${AMOUNT}`, [QUANTITY, PRICE], compute((a, b) => cents(a * b))],
  [TAX, [NET, RATE], compute((net, rate) => cents(net * share(rate)))],
  [TAX, [NET], taxOn((net) => net)],
  [TAX, [QUANTITY, PRICE], taxOn((a, b) => a * b)],
  [TAX, [`${PRICE} ${AMOUNT}`], taxOn((net) => net)],
  // At most a fifth of what it is added to.
  [TAX, [TOTAL], taxOn((total) => total / 1.2)],
];

/** Words that make a field the upper end of the one named with the others. */
const PAIRS: ReadonlyMap<string, readonly string[]> = new Map([
  ["max", ["min"]],
  ["maximum", ["minimum"]],
  ["high", ["low"]],
  ["end", ["start", "begin"]],
  ["ends", ["starts", "begins"]],
  ["ended", ["started"]],
  ["to", ["from"]],
  ["until", ["from", "since"]],
  ["out", ["in"]],
  ["checkout", ["checkin"]],
  ["closes", ["opens"]],
  ["dropoff", ["pickup"]],
  ["return", ["departure"]],
  ["fin", ["debut"]],
  ["retour", ["depart"]],
  ["ttc", ["ht"]],
]);

/** Words that change nothing to whose name or address it is. */
const TRANSPARENT = new Set(["work", "personal", "professional", "pro"]);

interface Dependence {
  /** Names of the entries it follows from, `undefined` for those missing. */
  sources: readonly (string | undefined)[];
  derive: Derive;
}

/** A source of a rule, with what its first character says. */
interface Source {
  keys: readonly string[];
  isOptional: boolean;
  isEvery: boolean;
}

interface ReadRule {
  sources: readonly Source[];
  derive: Derive;
}

/** By the name of the target. Read when the first object is planned. */
let rulesOf: Map<string, ReadRule[]> | undefined;

function readRules(): Map<string, ReadRule[]> {
  const read = new Map<string, ReadRule[]>();
  for (const [target, texts, derive] of RULES) {
    const sources = texts.map((text) => ({
      keys: text.replace(/^[?*]/, "").split(" "),
      isOptional: text.startsWith("?"),
      isEvery: text.startsWith("*"),
    }));
    for (const name of target.split(" ")) {
      read.set(name, [...(read.get(name) ?? []), { sources, derive }]);
    }
  }
  return read;
}

/** Entry names by their words, joined. */
type Names = ReadonlyMap<string, string>;

const LIMITS = setOf(`${CREATED} ${UPDATED}`);

/** The entries a source of a rule stands for, `null` when it lacks one. */
function findSources(
  { keys, isOptional, isEvery }: Source,
  owner: string,
  name: string,
  names: Names,
): (string | undefined)[] | null {
  const found: string[] = [];
  const add = (one: string | undefined) => {
    if (one !== undefined && one !== name) found.push(one);
  };
  for (const key of keys) {
    if (key === PAST) {
      for (const [joined, one] of names) {
        if (!LIMITS.has(joined) && isPast(wordsOf(one))) add(one);
      }
    } else add(names.get(owner + key));
    if (found.length > 0 && !isEvery) break;
  }
  if (found.length === 0) return isOptional ? [undefined] : null;
  return found;
}

function findLink(name: string, names: Names): Dependence | null {
  const words = wordsOf(name);
  const rules = (rulesOf ??= readRules());
  for (let from = 0; from < words.length; from++) {
    const target = from === 0 ? joinedOf(name) : words.slice(from).join("");
    const isEvent =
      words.length - from === 2 && isPast(words) && !LIMITS.has(target);
    const applicable = rules.get(target) ?? (isEvent ? rules.get(PAST) : null);
    if (!applicable) continue;
    const stem = words.slice(0, from).join("");
    for (const owner of TRANSPARENT.has(stem) ? [stem, ""] : [stem]) {
      for (const { sources, derive } of applicable) {
        const found = sources.map((source) =>
          findSources(source, owner, name, names),
        );
        if (found.every((one) => one !== null)) {
          return { sources: found.flat(), derive };
        }
      }
    }
  }
  for (let index = 0; index < words.length; index++) {
    for (const opposite of PAIRS.get(words[index]!) ?? []) {
      const found = names.get(words.with(index, opposite).join(""));
      if (found !== undefined) return { sources: [found], derive: above };
    }
  }
  return null;
}

/** What the fields of an object have to do with each other. */
interface Relations {
  /** Indices of the entries, each after those it follows from. */
  readonly order: readonly number[];
  /** Whether that is the order they are declared in. */
  readonly isDeclared: boolean;
  /** The key of an entry, linked to the fields drawn before it. */
  link(index: number, key: Key, drawn: Readonly<Record<string, unknown>>): Key;
}

/** Relations between entries of these names, `null` when there are none. */
export function relate(entries: readonly string[]): Relations | null {
  const names = new Map(entries.map((name) => [joinedOf(name), name]));
  const links = entries.map((name) => findLink(name, names));
  if (links.every((link) => link === null)) return null;

  const order: number[] = [];
  const seen = new Set<number>();
  const place = (index: number) => {
    if (seen.has(index)) return;
    seen.add(index);
    for (const source of links[index]?.sources ?? []) {
      if (source !== undefined) place(entries.indexOf(source));
    }
    order.push(index);
  };
  for (let index = 0; index < entries.length; index++) place(index);

  return {
    order,
    isDeclared: order.every((index, at) => index === at),
    link(index, key, drawn) {
      const link = links[index]!;
      // The caller said what such a field holds.
      if (link === null || key.isCustom) return key;
      const linked: Meaning = (faker, kind, room) => {
        const value = link.derive(
          link.sources.map((source) =>
            source === undefined ? undefined : drawn[source],
          ),
          {
            faker,
            room,
            above: (low) => key.meaning?.(faker, kind, room, low),
          },
        );
        if (typeof value === "number" || value instanceof Date) {
          return toKind(value, kind, wordsOf(key.name));
        }
        if (typeof value === "boolean") {
          return kind === "boolean" ? value : undefined;
        }
        // An email address is one whatever format the schema asks for.
        return kind === "string" || kind === "constrained" ? value : undefined;
      };
      const sources = link.sources.filter((source) => source !== undefined);
      return { ...key, linked, sources };
    },
  };
}

/**
 * What the entries of these names are drawn under, given the key of what holds
 * them.
 */
export function keysOf(
  names: readonly string[],
): (holder: Key, semantics: SemanticTable | null) => readonly Key[] {
  const namingsUnder = namingsOf(names);
  const unnamed = names.map(() => UNNAMED);
  let known: readonly Naming[] | undefined;
  let table: SemanticTable | undefined;
  let keys: readonly Key[] = [];
  return (holder, semantics) => {
    if (semantics === null || holder === UNNAMED) return unnamed;
    const found = namingsUnder(holder.name);
    if (found !== known || semantics !== table) {
      keys = found.map(semantics);
      known = found;
      table = semantics;
    }
    return keys;
  };
}
