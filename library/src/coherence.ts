/**
 * Fields of one object that follow from others: an email address from the
 * name, an end from its start, a total from what it adds up.
 *
 * What follows is only suggested to a field, which is drawn after those it
 * depends on. It is drawn the usual way when the schema refuses the
 * suggestion, and `fake()` and `resolve` are asked first as ever.
 */
import type { Faker } from "@faker-js/faker";
import * as fast from "./fast-values.ts";
import { intBetween, randomOf } from "./random.ts";
import { type AnySchema, entryNames, factsOf, isOmittable } from "./schema.ts";
import { joinedOf, keysOf, wordsOf } from "./semantic-names.ts";
import { DAY, toKind } from "./semantic-ranges.ts";
import {
  type Key,
  type Meaning,
  NO_KEY,
  type SemanticTable,
  slugOf,
} from "./semantics.ts";
import { type Link, MAY_OMIT } from "./state.ts";

/**
 * The value of a field given those of its sources, or `undefined` when they
 * are not what their names say. `usual` draws what the name alone suggests.
 */
type Derive = (
  sources: readonly unknown[],
  faker: Faker,
  usual: () => unknown,
) => string | number | Date | undefined;

interface Rule {
  /** Names of the field, without separators. */
  target: string;
  /** Names of each source, the preferred ones first. */
  sources: readonly string[];
  /** Fields next to which the result would be wrong. */
  unless?: string;
  derive: Derive;
}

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
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d/.test(value)) {
    return undefined;
  }
  // Without a zone a time would be read in that of the machine.
  const isLocal = /[T ][\d:.]+$/.test(value);
  const time = Date.parse(isLocal ? `${value}Z` : value);
  return Number.isNaN(time) ? undefined : time;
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
  return Math.max(0, Math.floor((now - from) / (365.2425 * DAY)));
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

const FIRST = "firstname prenom givenname";
const LAST = "lastname surname familyname nomdefamille nom";
const FULL = "fullname nomcomplet name nom displayname";
const EMAIL =
  "email courriel mail emailaddress adresseemail adressemail adressecourriel";
const USERNAME = "username pseudo";
const BIRTH = "birthdate dateofbirth dob birthday datenaissance";
const CREATED =
  "createdat createdon datecreated creationdate creele datecreation";
const UPDATED =
  "updatedat updatedon modifiedat modifiele misajourle datemodification " +
  "lastmodified";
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
  { target: FULL, sources: [FIRST, LAST], derive: fullName },
  { target: EMAIL, sources: [FIRST, LAST], derive: fromName(fast.email) },
  { target: EMAIL, sources: [FULL], derive: fromName(fast.email) },
  { target: USERNAME, sources: [FIRST, LAST], derive: fromName(fast.username) },
  { target: USERNAME, sources: [FULL], derive: fromName(fast.username) },
  { target: "slug", sources: ["title titre name nom"], derive: slug },
  { target: "age", sources: [BIRTH], derive: age },
  {
    target: `${UPDATED} publishedat publieele datepublication`,
    sources: [CREATED],
    derive: since,
  },
  {
    target:
      "deletedat supprimele archivedat closedat canceledat cancelledat " +
      "completedat finishedat resolvedat lastlogin lastloginat lastseenat",
    sources: [`${UPDATED} startedat ${CREATED}`],
    derive: since,
  },
  {
    target: "paidat paymentdate datepaiement",
    sources: [`${ISSUED} ${ORDERED} ${CREATED}`],
    derive: since,
  },
  {
    target: SHIPPED,
    sources: [`paidat ${ORDERED} ${CREATED}`],
    derive: since,
  },
  {
    target: "deliveredat datelivraison",
    sources: [`${SHIPPED} ${ORDERED} ${CREATED}`],
    derive: since,
  },
  {
    target: "duedate dueat dateecheance echeance",
    sources: [`${ISSUED} ${CREATED}`],
    derive: days(15, 60),
  },
  {
    target: "totalpages pagecount",
    sources: ["page currentpage"],
    derive: above,
  },
  {
    target: TOTAL,
    sources: ["quantity qty quantite", "unitprice prixunitaire price prix"],
    unless: `${SUBTOTAL} ${TAX} ${SHIPPING} ${REDUCTION}`,
    derive: product,
  },
  {
    target: TOTAL,
    sources: [SUBTOTAL, TAX, SHIPPING],
    unless: REDUCTION,
    derive: sum,
  },
  {
    target: TOTAL,
    sources: [SUBTOTAL, TAX],
    unless: REDUCTION,
    derive: sum,
  },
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

/** A {@link Rule} read once and for all. */
interface Reading {
  sources: readonly (readonly string[])[];
  unless: readonly string[];
  derive: Derive;
}

/** By the name of the target. Read when the first object is planned. */
let readings: Map<string, Reading[]> | undefined;

function readRules(): Map<string, Reading[]> {
  const read = new Map<string, Reading[]>();
  for (const { target, sources, unless, derive } of RULES) {
    const reading: Reading = {
      sources: sources.map((names) => names.split(" ")),
      unless: unless?.split(" ") ?? [],
      derive,
    };
    for (const name of target.split(" ")) {
      const known = read.get(name);
      if (known === undefined) read.set(name, [reading]);
      else known.push(reading);
    }
  }
  return read;
}

/** Entry names by their words, joined. */
type Names = ReadonlyMap<string, string>;

function findLink(name: string, names: Names): Dependence | null {
  const words = wordsOf(name);
  const rules = (readings ??= readRules());
  for (let from = 0; from < words.length; from++) {
    const target = from === 0 ? joinedOf(name) : words.slice(from).join("");
    const applicable = rules.get(target);
    if (applicable === undefined) continue;
    const stem = words.slice(0, from).join("");
    for (const owner of TRANSPARENT.has(stem) ? [stem, ""] : [stem]) {
      const find = (keys: readonly string[]) => {
        for (const key of keys) {
          const found = names.get(owner + key);
          if (found !== undefined && found !== name) return found;
        }
        return undefined;
      };
      for (const { sources, unless, derive } of applicable) {
        const found = sources.map(find);
        if (found.every((one) => one !== undefined) && !find(unless)) {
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
export interface Relations {
  /** Indices of the entries, each after those it follows from. */
  readonly order: readonly number[];
  /** Whether that is the order they are declared in. */
  readonly isDeclared: boolean;
  /** Names of the entries that follow from one. */
  followersOf(name: string): readonly string[];
  /**
   * What an entry has to be given the fields drawn before it, or `null` when
   * nothing links it to them.
   */
  link(
    index: number,
    key: Key,
    drawn: Readonly<Record<string, unknown>>,
  ): Link | null;
}

/** Relations between entries of these names, `null` when there are none. */
function relate(entries: readonly string[]): Relations | null {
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
    followersOf: (name) =>
      entries.filter((_, index) => links[index]?.sources.includes(name)),
    link(index, key, drawn) {
      const link = links[index]!;
      const name = entries[index]!;
      // The caller said what such a field holds.
      if (link === null || key.isCustom) return null;
      const meaning: Meaning = (faker, kind) => {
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
          : toKind(value, kind, wordsOf(name));
      };
      return { key, meaning };
    },
  };
}

/** The entries of an object schema, by index. */
export interface Shape {
  readonly names: readonly string[];
  /** The mode each is drawn in: see state.ts. */
  readonly modes: readonly number[];
  /** What each is drawn under, given the key of the entry around them. */
  keysUnder(around: Key, semantics: SemanticTable | null): readonly Key[];
  readonly relations: Relations | null;
}

export function shapeOf(head: AnySchema): Shape {
  return (factsOf(head).shape ??= readShape(head));
}

function readShape(head: AnySchema): Shape {
  const names = entryNames(head);
  return {
    names,
    // An object sees `constructor` in any object: leaving that key out hands
    // Object.prototype's to its schema.
    modes: names.map((name) =>
      isOmittable(head.entries[name]) && !(name in Object.prototype)
        ? MAY_OMIT
        : 0,
    ),
    keysUnder: findKeys(names),
    relations: relate(names),
  };
}

function findKeys(names: readonly string[]): Shape["keysUnder"] {
  const namesUnder = keysOf(names);
  let known: readonly string[] | undefined;
  let table: SemanticTable | null | undefined;
  let keys: readonly Key[] = [];
  return (around, semantics) => {
    const found = namesUnder(around.name);
    if (found !== known || semantics !== table) {
      keys = found.map(semantics ?? (() => NO_KEY));
      known = found;
      table = semantics;
    }
    return keys;
  };
}
