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
import { intBetween, randomOf } from "./random.ts";
import {
  BIRTH,
  CREATED,
  EMAIL,
  FIRST_NAME,
  FULL_NAME,
  joinedOf,
  LAST_NAME,
  type Naming,
  namingsOf,
  UPDATED,
  USERNAME,
  wordsOf,
} from "./semantic-names.ts";
import { toKind } from "./semantic-ranges.ts";
import {
  type Key,
  type Meaning,
  type SemanticTable,
  slugOf,
  UNNAMED,
} from "./semantics.ts";

/**
 * The value of a field given those of its sources, or `undefined` when they
 * are not what their names say. `usual` draws what the name alone suggests.
 */
type Derive = (
  sources: readonly unknown[],
  faker: Faker,
  usual: () => unknown,
) => string | number | Date | undefined;

type Rule = readonly [
  /** Names of the field, without separators. */
  target: string,
  /** Names of each source, the preferred ones first. */
  sources: readonly string[],
  derive: Derive,
  /** Fields next to which the result would be wrong. */
  unless?: string,
];

const areTexts = (values: readonly unknown[]): values is string[] =>
  values.every((value) => typeof value === "string" && value !== "");

/** Titles and suffixes around a full name: `Mr.`, `III`, `PhD`. */
const AROUND_NAME = /^(\S+\.|I{1,3}|IV|V|MD|DDS|DVM|PhD)$/;

/** Draws from a first and a last name, or from both in one text. */
const fromName =
  (draw: typeof fast.email): Derive =>
  (sources, faker) => {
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

const fullName: Derive = (sources, faker) => {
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

/** Between the source and the reference date, or soon after a later source. */
const since: Derive = ([source], faker) => {
  const from = instantOf(source);
  if (from === undefined) return undefined;
  const now = faker.defaultRefDate().getTime();
  const to = from < now ? now : from + 7 * DAY;
  return new Date(intBetween(randomOf(faker), from, to));
};

const days =
  (min: number, max: number): Derive =>
  ([source], faker) => {
    const from = instantOf(source);
    return from === undefined
      ? undefined
      : new Date(from + intBetween(randomOf(faker), min, max) * DAY);
  };

const USUAL_ATTEMPTS = 8;

/** A date some days later, or a number that is not lower. */
const above: Derive = (sources, faker, usual) => {
  const [source] = sources;
  if (instantOf(source) !== undefined)
    return days(1, 14)(sources, faker, usual);
  if (typeof source !== "number" && typeof source !== "bigint") {
    return undefined;
  }
  const low = Number(source);
  for (let attempt = 0; attempt < USUAL_ATTEMPTS; attempt++) {
    const value = usual();
    if (value === undefined) {
      const room = Math.max(10, Math.abs(Math.trunc(low)));
      return low + intBetween(randomOf(faker), 1, room);
    }
    if (Number(value) >= low) return Number(value);
  }
  return low;
};

const age: Derive = ([birth], faker) => {
  const from = instantOf(birth);
  if (from === undefined) return undefined;
  const now = faker.defaultRefDate().getTime();
  return Math.max(0, Math.floor((now - from) / MEAN_YEAR));
};

/** Amounts are in cents at the finest: 0.1 + 0.2 is 0.3. */
const amount =
  (combine: (a: number, b: number) => number): Derive =>
  (sources) =>
    sources.every((source) => typeof source === "number")
      ? Math.round((sources as number[]).reduce(combine) * 100) / 100
      : undefined;
const sum = amount((a, b) => a + b);
const product = amount((a, b) => a * b);

const FULL = `${FULL_NAME} name nom displayname`;
const ISSUED =
  "issuedat issuedate issuedon invoicedate dateemission datefacture";
const ORDERED = "orderedat orderdate placedat datecommande";
const SHIPPED = "shippedat dateexpedition";
const TOTAL =
  "total totalamount totalprice linetotal grandtotal montanttotal prixtotal " +
  "montantttc totalttc";
const SUBTOTAL = "subtotal soustotal montantht totalht";
const TAX = "tax taxamount vat vatamount tva montanttva";
const SHIPPING = "shipping shippingcost shippingfee fraislivraison";
const REDUCTION = "discount remise coupon tip refund";

/** Of the rules for a field, the first whose sources are there applies. */
const RULES: readonly Rule[] = [
  [FULL, [FIRST_NAME, `${LAST_NAME} nom`], fullName],
  [EMAIL, [FIRST_NAME, `${LAST_NAME} nom`], fromName(fast.email)],
  [EMAIL, [FULL], fromName(fast.email)],
  [USERNAME, [FIRST_NAME, `${LAST_NAME} nom`], fromName(fast.username)],
  [USERNAME, [FULL], fromName(fast.username)],
  ["slug", ["title titre name nom"], slug],
  ["age", [BIRTH], age],
  [`${UPDATED} publishedat publieele datepublication`, [CREATED], since],
  [
    "deletedat supprimele archivedat closedat canceledat cancelledat " +
      "completedat finishedat resolvedat lastlogin lastloginat lastseenat",
    [`${UPDATED} startedat ${CREATED}`],
    since,
  ],
  [
    "paidat paymentdate datepaiement",
    [`${ISSUED} ${ORDERED} ${CREATED}`],
    since,
  ],
  [SHIPPED, [`paidat ${ORDERED} ${CREATED}`], since],
  ["deliveredat datelivraison", [`${SHIPPED} ${ORDERED} ${CREATED}`], since],
  [
    "duedate dueat dateecheance echeance",
    [`${ISSUED} ${CREATED}`],
    days(15, 60),
  ],
  ["totalpages pagecount", ["page currentpage"], above],
  [
    TOTAL,
    ["quantity qty quantite", "unitprice prixunitaire price prix"],
    product,
    `${SUBTOTAL} ${TAX} ${SHIPPING} ${REDUCTION}`,
  ],
  [TOTAL, [SUBTOTAL, TAX, SHIPPING], sum, REDUCTION],
  [TOTAL, [SUBTOTAL, TAX], sum, REDUCTION],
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
  /** Names of the entries it follows from. */
  sources: readonly string[];
  derive: Derive;
}

/** By the name of the target. Read when the first object is planned. */
let rulesOf: Map<string, Rule[]> | undefined;

function readRules(): Map<string, Rule[]> {
  const read = new Map<string, Rule[]>();
  for (const rule of RULES) {
    for (const name of rule[0].split(" ")) {
      read.set(name, [...(read.get(name) ?? []), rule]);
    }
  }
  return read;
}

/** Entry names by their words, joined. */
type Names = ReadonlyMap<string, string>;

function findLink(name: string, names: Names): Dependence | null {
  const words = wordsOf(name);
  const rules = (rulesOf ??= readRules());
  for (let from = 0; from < words.length; from++) {
    const target = from === 0 ? joinedOf(name) : words.slice(from).join("");
    const applicable = rules.get(target);
    if (applicable === undefined) continue;
    const stem = words.slice(0, from).join("");
    for (const owner of TRANSPARENT.has(stem) ? [stem, ""] : [stem]) {
      const find = (keys: string) =>
        keys
          .split(" ")
          .map((key) => names.get(owner + key))
          .find((found) => found !== undefined && found !== name);
      for (const [, sources, derive, unless] of applicable) {
        const found = sources.map(find);
        const isWrong = unless !== undefined && find(unless) !== undefined;
        if (found.every((one) => one !== undefined) && !isWrong) {
          return { sources: found, derive };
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
      place(entries.indexOf(source));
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
      const linked: Meaning = (faker, kind) => {
        const value = link.derive(
          link.sources.map((source) => drawn[source]),
          faker,
          () => key.meaning?.(faker, kind),
        );
        if (typeof value === "string") {
          return kind === "string" || kind === "constrained"
            ? value
            : undefined;
        }
        return value === undefined
          ? undefined
          : toKind(value, kind, wordsOf(key.name));
      };
      return { ...key, linked, sources: link.sources };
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
