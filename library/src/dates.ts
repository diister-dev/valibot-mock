/** Lengths of time in milliseconds, and the texts that stand for instants. */

export const DAY = 86_400_000;
/** Leap days aside. */
export const YEAR = 365 * DAY;
export const MEAN_YEAR = 365.2425 * DAY;

/** How much of `toISOString()` each format keeps. */
const ISO_LENGTHS: Readonly<Record<string, number>> = {
  iso_date: 10,
  iso_date_time: 16,
  iso_date_time_second: 19,
  iso_timestamp: 24,
};

/** Writes an instant in the format of that name, `undefined` for another. */
export function writeIso(date: Date, format: string): string | undefined {
  const length = ISO_LENGTHS[format];
  return length === undefined ? undefined : date.toISOString().slice(0, length);
}

/** The instant an ISO date stands for, in UTC when it names no zone. */
export function readIso(text: string): number | undefined {
  if (!/^\d{4}-\d\d-\d\d/.test(text)) return undefined;
  // Without a zone a time would be read in that of the machine.
  const isLocal = /[T ][\d:.]+$/.test(text);
  const time = Date.parse(isLocal ? `${text}Z` : text);
  return Number.isNaN(time) ? undefined : time;
}

/** Writes an instant the way an ISO date is written. */
export function writeLike(text: string, time: number): string {
  const zone = text.endsWith("Z") ? "Z" : "";
  const iso = new Date(time).toISOString();
  return iso.slice(0, text.length - zone.length) + zone;
}
