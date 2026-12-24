/** Realistic values of the string formats valibot knows by name. */
import { domainName, email, url } from "./fast-values.ts";
import { DAY, MEAN_YEAR, YEAR } from "./dates.ts";
import { latest, referenceTime } from "./leaf-number.ts";
import { type Draw, fitWindow, type Pipe, type Way } from "./leaf-pipe.ts";
import { characters, intBetween, type Random, uuid } from "./random.ts";
import type { PipeItem } from "./schema.ts";

/** The fixed parts of a text. */
export interface Parts {
  startsWith: string;
  middle: string;
  endsWith: string;
}

export interface Format {
  /** Draws a value as found in the wild. */
  realistic?: Draw<string>;
  /** Fits a realistic value around fixed parts, `word` filling a gap. */
  fit?(value: string, parts: Parts, word: string): string;
  /**
   * Narrower patterns than the format's own, tried in this order when the
   * value also has to fit bounds or another pattern.
   */
  patterns: readonly RegExp[];
  /** Longest text the patterns give of their own when it exceeds the usual. */
  soft?: number;
  /** Whether the last digit depends on the others. */
  isChecksummed?: boolean;
}

const HOST = "[a-z]{3,}(?:-[a-z]+)?\\.(?:com|net|org|io)";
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

const TOP_LEVEL =
  "\\.(?:com|net|org|info|biz|io|dev|app|tv|co|ai|me|eu|uk|be|fr|de|es|it)";
const ENDS_HOST = new RegExp(`^${TOP_LEVEL}$`);
const NAMES_HOST = new RegExp(`^[a-z\\d][a-z\\d.-]*${TOP_LEVEL}(?:/|$)`);

function fitUrl(value: string, parts: Parts, word: string): string {
  const { startsWith, endsWith } = parts;
  let host = value.replace(/^https:\/\/|\/$/g, "");
  let text = (startsWith || "https://").replace(/^(https?)(?::\/?)?$/, "$1://");
  let middle = text.includes(parts.middle) ? "" : parts.middle;
  // `data:` and `mailto:` have no host.
  if (!text.includes("://")) return text + middle + word + endsWith;
  if (/[/.]$/.test(text) && !/:\/\/[^/]+\//.test(text)) {
    const isNamed = NAMES_HOST.test(middle);
    if (isNamed || ENDS_HOST.test(middle)) {
      host = isNamed ? middle : endHost(host, middle);
      middle = "";
    } else if (middle === "" && ENDS_HOST.test(endsWith)) {
      return text + endHost(host, endsWith);
    }
    text += host;
    if (!isNamed && middle + endsWith === "") return text;
  }
  if (!/:\/\/[^/]+\//.test(text)) text += "/";
  // Parts such as `/api/` bring slashes of their own.
  return (text + middle + word + endsWith).replace(/([^:/])\/{2,}/g, "$1/");
}

const EMAIL: Format = {
  realistic: (_, faker) => email(faker),
  fit: fitEmail,
  patterns: [
    new RegExp(`^[a-z]{3,}(?:[._][a-z]+)?\\d{0,2}@${HOST}$`),
    /^[a-z\d]+@[a-z\d]+\.[a-z]{2,}$/,
  ],
};

const ipv4 = (random: Random) =>
  `${intBetween(random, 1, 255)}.${intBetween(random, 0, 255)}.` +
  `${intBetween(random, 0, 255)}.${intBetween(random, 1, 254)}`;

const ipv6 = (random: Random) =>
  characters(random, 32, HEX).replace(/.{4}(?=.)/g, "$&:");

/** Of one code point each, and of one or two UTF-16 units. */
const EMOJI =
  "⌚⏰⚡⚽⛄⛵✅✨❌⭐😀😂😅😉😍😎🤔🙃🚀🔥🎉🌍🌈🍕🍎🎸🏆💡💎📚🐶🐱🦊🌵";

export const FORMATS: Readonly<Record<string, Format>> = {
  email: EMAIL,
  rfc_email: EMAIL,
  url: {
    realistic: (_, faker) => url(faker),
    fit: fitUrl,
    // For a path to follow the host.
    soft: 36,
    patterns: [
      new RegExp(
        `^https://${HOST}(?:/|(?:/[a-z\\d]{3,})+(?:\\.[a-z]{2,4})?)?$`,
      ),
      /^https?:\/\/[a-z\d]+(?:[.-][a-z\d]+)*(?::\d{2,4})?(?:\/[\w.~%-]*)*(?:\?[\w=&-]*)?(?:#[\w-]*)?$/,
      /^[a-z]+:[\w/.~?#&=:;,@!$'()*+-]+$/,
    ],
  },
  domain: {
    realistic: (_, faker) => domainName(faker),
    fit: (value, { startsWith, middle, endsWith }) =>
      startsWith + middle + endHost(value, endsWith),
    patterns: [
      new RegExp(`^${HOST}$`),
      /^[a-z]{3,}(?:-[a-z]+)?\.[a-z]{2,}$/,
      /^[a-z]{3,}(?:\.[a-z]{2,}){2,3}$/,
    ],
  },
  uuid: {
    realistic: uuid,
    patterns: [
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
      /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/,
    ],
  },
  ipv4: { realistic: ipv4, patterns: [] },
  ipv6: { realistic: ipv6, patterns: [] },
  ip: {
    realistic: (random) => (random() < 0.5 ? ipv4 : ipv6)(random),
    patterns: [],
  },
  emoji: {
    patterns: [
      new RegExp(`^[${EMOJI}]{1,3}$`, "u"),
      new RegExp(`^[${EMOJI}]+$`, "u"),
    ],
  },
  credit_card: {
    patterns: [
      /^(?:4\d{15}|5[135]\d{14}|2221\d{12}|3[47]\d{13}|6011\d{12}|3528\d{12}|36\d{12}|62\d{14})$/,
      /^(?:4\d{3}|5[135]\d\d)(?:(?: \d{4}){3}|(?:-\d{4}){3})$/,
    ],
    isChecksummed: true,
  },
  imei: {
    patterns: [/^35\d{13}$/, /^(?:\d{15}|\d\d-\d{6}-\d{6}-\d)$/],
    isChecksummed: true,
  },
  isbn: {
    patterns: [
      /^(?:97[89]\d{10}|\d{10})$/,
      /^(?:978-\d-\d\d-\d{6}-\d|\d-\d{3}-\d{5}-\d|978-\d{10})$/,
    ],
    isChecksummed: true,
  },
};

/** `text`, its last digit turned until the format takes the checksum. */
export function withChecksum(
  text: string,
  random: Random,
  accepts: Pipe["accepts"],
): string | null {
  const first = intBetween(random, 0, 9);
  for (let i = 0; i < 10; i++) {
    const candidate = text.slice(0, -1) + ((first + i) % 10);
    if (accepts(candidate)) return candidate;
  }
  return null;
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

const WEEKS = 52;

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
 * Ways to write a chronological format, one a layout, within the bounds of a
 * pipe: these compare texts, whatever the type of the requirement. Texts that
 * share a start follow each other too.
 */
export function chronological(
  type: string,
  items: readonly PipeItem[],
  startsWith: string,
): Way<string>[] {
  const isBefore = (text: string) =>
    text < startsWith ||
    items.some(({ type, requirement }) => {
      const bound = requirement as string;
      if (type === "min_value") return !(text >= bound);
      return type === "gt_value" && !(text > bound);
    });
  const isAfter = (text: string) =>
    (text > startsWith && !text.startsWith(startsWith)) ||
    items.some(({ type, requirement }) => {
      const bound = requirement as string;
      if (type === "max_value") return !(text <= bound);
      return type === "lt_value" && !(text < bound);
    });
  const isBounded =
    startsWith !== "" || items.some((item) => /_value$/.test(item.type));
  return SCALES[type]!.map((scale) => () => {
    const { first, last, year, write, tickOf } = scale;
    let min: number | undefined;
    let max: number | undefined;
    if (isBounded) {
      min = search(scale, (text) => !isBefore(text));
      max = search(scale, isAfter) - 1;
      if (min > max) return "no date or time lies within the bounds";
      if (min === first) min = undefined;
      if (max === last) max = undefined;
    }
    return (random, faker) => {
      let [low, high] = [first, last];
      if (tickOf) {
        const now = latest(tickOf(referenceTime(faker)), year, first, last);
        [low, high] = fitWindow(now - year, now, min, max);
      } else [low, high] = [min ?? first, max ?? last];
      const from = Math.max(first, Math.ceil(low));
      return write(intBetween(random, from, Math.min(last, Math.floor(high))));
    };
  });
}
