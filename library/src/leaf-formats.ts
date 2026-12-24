/** Realistic values of the string formats valibot knows by name. */

import { domainName, email, url } from "./fast-values.ts";
import type { Draw, Way } from "./leaf-pipe.ts";
import { fitWindow } from "./leaf-pipe.ts";
import { latest, referenceTime, YEAR } from "./leaf-number.ts";
import {
  characters,
  intBetween,
  pickOne,
  type Random,
  uuid,
} from "./random.ts";
import type { PipeItem } from "./schema.ts";

/** The fixed parts of a text. */
export interface Parts {
  startsWith: string;
  middle: string;
  endsWith: string;
}

export interface Format {
  /** Draws a value as found in the wild. */
  realistic: Draw<string>;
  /** Every realistic value matches the format. */
  certain?: boolean;
  /**
   * Realistic values, some of the shortest and longest that are common: where
   * none is accepted it is not worth drawing any.
   */
  samples: readonly string[];
  /** Fits a realistic value around fixed parts, `word` filling a gap. */
  fit?(value: string, parts: Parts, word: string): string;
  /**
   * Narrower patterns than the format's own, tried in this order when the
   * value also has to fit bounds or another pattern.
   */
  patterns?: readonly RegExp[];
}

const HOST = "[a-z]+(?:-[a-z]+)?\\.(?:com|net|org|io)";
const DIGITS = "0123456789";
const HEX = "0123456789abcdef";

/** The host with another end: a suffix, or all that follows a subdomain. */
function endHost(host: string, end: string): string {
  if (end === "") return host;
  const dot = host.lastIndexOf(".");
  return end.startsWith(".") ? host.slice(0, dot) + end : end;
}

function fitEmail(value: string, parts: Parts): string {
  const { startsWith, middle, endsWith } = parts;
  const [name, host] = value.split("@") as [string, string];
  let text = startsWith;
  // `bob` is completed to `bob.Una_Rath`, `bob.` and `bob@` as they are.
  if (!text.includes("@")) text += (/[a-z\d]$/i.test(text) ? "." : "") + name;
  text += middle;
  if (endsWith.includes("@")) return text + endsWith;
  return (text.includes("@") ? text : `${text}@`) + endHost(host, endsWith);
}

const TOP_LEVEL = /^\.(?:com|net|org|info|biz|io|dev|app|eu|uk|fr|de|es|it)$/;

function fitUrl(value: string, parts: Parts, word: string): string {
  const { startsWith, middle, endsWith } = parts;
  const host = value.replace(/^https:\/\/|\/$/g, "");
  let text = startsWith || "https://";
  // `data:` and `mailto:` have no host.
  if (!text.includes("://")) return text + middle + word + endsWith;
  if (/[/.]$/.test(text) && !/:\/\/[^/]+\//.test(text)) {
    if (middle === "" && TOP_LEVEL.test(endsWith)) {
      return text + endHost(host, endsWith);
    }
    text += host;
    if (middle + endsWith === "") return text;
  }
  if (!/:\/\/[^/]+\//.test(text)) text += "/";
  // Parts such as `/api/` bring slashes of their own.
  return (text + middle + word + endsWith).replace(/([^:/])\/{2,}/g, "$1/");
}

const EMAIL: Format = {
  realistic: (_, faker) => email(faker),
  samples: ["Una.Rath@yahoo.com", "Clement_Ratke57@hotmail.com"],
  fit: fitEmail,
  patterns: [
    new RegExp(`^[a-z]+(?:[._][a-z]+)?\\d{0,2}@${HOST}$`),
    /^[a-z\d]+@[a-z\d]+\.[a-z]{2,}$/,
  ],
};

const ipv4: Draw<string> = (random) =>
  `${intBetween(random, 1, 255)}.${intBetween(random, 0, 255)}.` +
  `${intBetween(random, 0, 255)}.${intBetween(random, 1, 254)}`;

const ipv6: Draw<string> = (random) => {
  let text = characters(random, 4, HEX);
  for (let i = 1; i < 8; i++) text += `:${characters(random, 4, HEX)}`;
  return text;
};

const SAMPLE_IPV4 = "79.118.189.124";
const SAMPLE_IPV6 = "1c7b:f881:47ac:614e:37e0:9f38:e28c:a737";
const SAMPLE_UUID = "1c7bf881-47ac-4614-8e37-e09f38e28ca7";

export const FORMATS: Readonly<Record<string, Format>> = {
  email: EMAIL,
  rfc_email: EMAIL,
  url: {
    realistic: (_, faker) => url(faker),
    samples: ["https://bad-yogurt.info/", "https://well-lit-carnival.name"],
    fit: fitUrl,
    patterns: [
      new RegExp(`^https://${HOST}(?:/[a-z\\d]+)*/?$`),
      /^https?:\/\/[a-z\d]+(?:[.-][a-z\d]+)*(?::\d{2,4})?(?:\/[\w.~%-]*)*(?:\?[\w=&-]*)?(?:#[\w-]*)?$/,
      /^[a-z]+:[\w/.~?#&=:;,@!$'()*+-]+$/,
    ],
  },
  domain: {
    realistic: (_, faker) => domainName(faker),
    samples: ["sad-barium.com", "talkative-pantyhose.info"],
    fit: (value, { startsWith, middle, endsWith }, word) =>
      startsWith +
      middle +
      (endsWith === "" || endsWith.startsWith(".")
        ? endHost(value, endsWith)
        : word + (/^[a-z\d]/i.test(endsWith) ? "." : "") + endsWith),
    patterns: [new RegExp(`^${HOST}$`), /^[a-z\d]+(?:\.[a-z\d]+)*\.[a-z]{2,}$/],
  },
  uuid: {
    realistic: uuid,
    samples: [SAMPLE_UUID],
    certain: true,
    patterns: [
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
      /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/,
    ],
  },
  ipv4: { realistic: ipv4, samples: [SAMPLE_IPV4], certain: true },
  ipv6: { realistic: ipv6, samples: [SAMPLE_IPV6], certain: true },
  ip: {
    realistic: (random, faker, path) =>
      (random() < 0.5 ? ipv4 : ipv6)(random, faker, path),
    samples: [SAMPLE_IPV4, SAMPLE_IPV6],
    certain: true,
  },
};

/** What the draws of a checksummed number have to fit. */
export interface NumberShape {
  min: number;
  max: number;
  startsWith: string;
  endsWith: string;
}

/**
 * The layouts of each checksummed number: the digits it may start with and
 * how the others are grouped. The first list is drawn from, the second only
 * when the constraints leave nothing of the first.
 */
const LAYOUTS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  credit_card: [
    [
      "4###############",
      "51##############",
      "53##############",
      "55##############",
      "2221############",
      "34#############",
      "37#############",
      "6011############",
      "3528############",
      "36############",
      "62##############",
    ],
    [
      "4############",
      "4##################",
      "36#############",
      "62###############",
      "62################",
      "62#################",
      "4### #### #### ####",
      "4###-####-####-####",
      "51## #### #### ####",
      "51##-####-####-####",
      "37## ###### #####",
      "37##-######-#####",
    ],
  ],
  imei: [["35#############"], ["###############", "##-######-######-#"]],
  isbn: [
    ["978##########", "979##########", "##########"],
    ["978-#-##-######-#", "#-###-#####-#", "978-##########", "#########X"],
  ],
};

export const isChecksummed = (type: string): boolean => type in LAYOUTS;

/**
 * Ways to draw digits in a layout, then turn one of them until the format's
 * own validation, `isValid`, takes the checksum.
 */
export function checksummed(
  type: string,
  shape: NumberShape,
  isValid: (value: unknown) => boolean,
): Way<string>[] {
  return LAYOUTS[type]!.map((layouts) => () => {
    const templates = layouts
      .filter(({ length }) => length >= shape.min && length <= shape.max)
      .map((layout) => overlay(layout, shape))
      .filter((template) => template !== null);
    if (templates.length === 0) {
      return `no ${type} has the length, start and end asked for`;
    }
    return {
      draw: (random) => solve(random, pickOne(random, templates), isValid),
    };
  });
}

/** Writes the wanted ends over a layout, or returns null if it clashes. */
function overlay(layout: string, shape: NumberShape): string | null {
  const { startsWith, endsWith } = shape;
  const { length } = layout;
  if (startsWith.length > length || endsWith.length > length) return null;
  const template = [...layout];
  const write = (text: string, from: number) =>
    [...text].every((character, i) => {
      const at = from + i;
      const current = template[at]!;
      const fits =
        current === character ||
        (current === "#" && character >= "0" && character <= "9");
      template[at] = character;
      return fits;
    });
  return write(startsWith, 0) && write(endsWith, length - endsWith.length)
    ? template.join("")
    : null;
}

function solve(
  random: Random,
  template: string,
  isValid: (value: unknown) => boolean,
): string | null {
  const free = template.lastIndexOf("#");
  let text = "";
  for (let i = 0; i < template.length; i++) {
    const character = template[i]!;
    text +=
      character === "#" && i !== free
        ? pickOne(random, DIGITS_LIST)
        : character;
  }
  if (free < 0) return isValid(text) ? text : null;
  const head = text.slice(0, free);
  const tail = text.slice(free + 1);
  const first = intBetween(random, 0, 9);
  for (let i = 0; i < 10; i++) {
    const candidate = head + DIGITS[(first + i) % 10]! + tail;
    if (isValid(candidate)) return candidate;
  }
  return null;
}

const DIGITS_LIST = [...DIGITS];

/** Emoji of one code point each, by the UTF-16 units they take. */
const NARROW_EMOJI = [..."⌚⏰⚡⚽⛄⛵✅✨❌⭐"];
const WIDE_EMOJI = [..."😀😂😅😉😍😎🤔🙃🚀🔥🎉🌍🌈🍕🍎🎸🏆💡💎📚🐶🐱🦊🌵"];

export interface EmojiShape {
  graphemes: { min: number; max: number };
  length: { min: number; max: number };
  bytes: { min: number; max: number };
}

/** A few emoji, often enough of the count, length and bytes asked for. */
export function emoji(shape: EmojiShape): Draw<string> | null {
  const { graphemes, length, bytes } = shape;
  // Each emoji is one grapheme, of 1 unit and 3 bytes or 2 units and 4 bytes.
  const least = Math.max(
    1,
    graphemes.min,
    Math.ceil(length.min / 2),
    Math.ceil(bytes.min / 4),
  );
  const most = Math.min(graphemes.max, length.max, Math.floor(bytes.max / 3));
  if (least > most) return null;
  return (random) => {
    const count = intBetween(random, least, Math.min(most, least + 2));
    const narrow = intBetween(random, 0, count);
    let text = "";
    for (let i = 0; i < count; i++) {
      text += pickOne(random, i < narrow ? NARROW_EMOJI : WIDE_EMOJI);
    }
    return text;
  };
}

/**
 * A date or time format as a scale of ticks: writing them in order gives texts
 * in order, which is how valibot compares strings to `minValue` and others.
 */
interface Scale {
  first: number;
  last: number;
  write(tick: number): string;
  /** The tick of an instant; without it the whole scale is drawn from. */
  tickOf?(time: number): number;
  /** Ticks in a year. */
  year: number;
}

const YEAR_0 = -62167219200000;
const YEAR_9999 = 253402300799999;

function dates(unit: number, write: (iso: string) => string): Scale {
  return {
    first: YEAR_0 / unit,
    last: Math.floor(YEAR_9999 / unit),
    write: (tick) => write(new Date(tick * unit).toISOString()),
    tickOf: (time) => Math.floor(time / unit),
    year: YEAR / unit,
  };
}

const two = (value: number) => (value < 10 ? `0${value}` : `${value}`);

const spaced = (iso: string, end: number) =>
  `${iso.slice(0, 10)} ${iso.slice(11, end)}`;

const DAY = 86_400_000;
const WEEKS = 52;
const MEAN_YEAR = 365.2425 * DAY;

/** The layouts of each format, the usual one first. */
const SCALES: Readonly<Record<string, readonly Scale[]>> = {
  iso_date: [dates(DAY, (iso) => iso.slice(0, 10))],
  iso_date_time: [
    dates(60_000, (iso) => iso.slice(0, 16)),
    dates(60_000, (iso) => spaced(iso, 16)),
  ],
  iso_date_time_second: [
    dates(1000, (iso) => iso.slice(0, 19)),
    dates(1000, (iso) => spaced(iso, 19)),
  ],
  iso_timestamp: [
    dates(1, (iso) => iso),
    dates(1000, (iso) => `${iso.slice(0, 19)}Z`),
    dates(1, (iso) => spaced(iso, 24)),
    dates(1000, (iso) => `${iso.slice(0, 19)}+00:00`),
  ],
  iso_time: [
    {
      first: 0,
      last: 1439,
      year: 0,
      write: (tick) => `${two(Math.floor(tick / 60))}:${two(tick % 60)}`,
    },
  ],
  iso_time_second: [
    {
      first: 0,
      last: 86_399,
      year: 0,
      write: (tick) =>
        `${two(Math.floor(tick / 3600))}:${two(Math.floor(tick / 60) % 60)}:${two(tick % 60)}`,
    },
  ],
  iso_week: [
    {
      first: 0,
      last: 10_000 * WEEKS - 1,
      year: WEEKS,
      write: (tick) =>
        `${String(Math.floor(tick / WEEKS)).padStart(4, "0")}-W${two((tick % WEEKS) + 1)}`,
      tickOf: (time) => Math.floor((time - YEAR_0) / (MEAN_YEAR / WEEKS)),
    },
  ],
};

export const isChronological = (type: string): boolean => type in SCALES;

/** Whether `text` is on the right side of the bounds of `items`. */
export type Order = (text: string) => -1 | 0 | 1;

/** Tells where a text stands relative to all the bounds of a pipe. */
export function readOrder(
  items: readonly PipeItem[],
  startsWith: string,
): Order | null {
  const above: ((text: string) => boolean)[] = [];
  const below: ((text: string) => boolean)[] = [];
  if (startsWith !== "") {
    above.push((text) => text >= startsWith);
    below.push((text) => text < startsWith || text.startsWith(startsWith));
  }
  for (const { type, requirement } of items) {
    // Compared as valibot does, whatever the type of the requirement.
    const bound = requirement as string;
    if (type === "min_value") above.push((text) => text >= bound);
    else if (type === "gt_value") above.push((text) => text > bound);
    else if (type === "max_value") below.push((text) => text <= bound);
    else if (type === "lt_value") below.push((text) => text < bound);
  }
  if (above.length + below.length === 0) return null;
  return (text) => {
    if (!above.every((test) => test(text))) return -1;
    return below.every((test) => test(text)) ? 0 : 1;
  };
}

/** The first tick from which `reached` holds, `last + 1` when none does. */
function search(scale: Scale, reached: (text: string) => boolean): number {
  let low = scale.first;
  let high = scale.last + 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (reached(scale.write(middle))) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * Ways to write a chronological format within `order`, one a layout. With
 * `accepts`, what else the text has to pass, days and weeks are gone through
 * until one does: one in thirty ends with `-01`.
 */
export function chronological(
  type: string,
  order: Order | null,
  accepts: ((text: string) => boolean) | null,
): Way<string>[] {
  return SCALES[type]!.map((scale) => () => {
    const { first, last, year, write, tickOf } = scale;
    let min: number | undefined;
    let max: number | undefined;
    if (order) {
      min = search(scale, (text) => order(text) >= 0);
      max = search(scale, (text) => order(text) > 0) - 1;
      if (min > max) return "no date or time lies within the bounds";
      if (min === first) min = undefined;
      if (max === last) max = undefined;
    }
    const walked = accepts !== null && year <= 366;
    // The last window gone through in vain, not to do so at every draw.
    let [emptyLow, emptyHigh] = [NaN, NaN];
    const writeFrom = (tick: number, low: number, high: number) => {
      if (!walked) return write(tick);
      if (low === emptyLow && high === emptyHigh) return null;
      const span = high - low + 1;
      const steps = Math.min(span, year + 1);
      for (let i = 0; i < steps; i++) {
        const text = write(low + ((tick - low + i) % span));
        if (accepts(text)) return text;
      }
      if (steps === span) [emptyLow, emptyHigh] = [low, high];
      return null;
    };
    if (!tickOf || (min !== undefined && max !== undefined)) {
      const low = min ?? first;
      const high = max ?? last;
      return {
        draw: (random) => writeFrom(intBetween(random, low, high), low, high),
      };
    }
    return {
      draw: (random, faker) => {
        const now = latest(tickOf(referenceTime(faker)), year, first, last);
        const usual = fitWindow(now - year, now, min, max);
        const low = Math.max(first, Math.ceil(usual[0]));
        const high = Math.min(last, Math.floor(usual[1]));
        return writeFrom(intBetween(random, low, high), low, high);
      },
    };
  });
}

/**
 * Dates within the years of the texts `like` draws: a pattern may ask for years
 * far from the reference date, and knows nothing of the length of months.
 */
export function inYearsOf(type: string, like: Draw<string>): Draw<string> {
  const { last, year, write, tickOf } = SCALES[type]![0]!;
  return (random, faker, path) => {
    const text = like(random, faker, path);
    if (text === null || !tickOf) return text;
    const start = tickOf(Date.parse(`${text.slice(0, 4)}-01-01T00:00:00Z`));
    return write(Math.min(last, start + intBetween(random, 0, year - 1)));
  };
}
