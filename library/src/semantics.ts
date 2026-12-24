import type { Faker } from "@faker-js/faker";
import * as fast from "./fast-values.ts";

/**
 * Semantic field-name generation — the "zero-declaration realistic tier".
 *
 * A plain `v.string()` carries no hint about WHAT it holds, so the generator
 * falls back to random alphanumerics. But the field's KEY very often does:
 * `firstname`, `email`, `city`… This module maps normalized entry keys to
 * realistic faker generators, applied only when no stronger signal exists
 * (explicit `fake()` metadata and validator pipes like `v.email()` always win).
 *
 * Locale-aware by construction: generators go through the SAME faker instance
 * as everything else, so `{ faker: { locale: [locales.fr], seed } }` yields
 * French names, deterministically.
 */
export type SemanticGenerator = (faker: Faker) => string;

/** Lowercase + strip every non-letter: `first_name`, `First-Name`, `firstName`
 *  all normalize to `firstname`. */
export function normalizeSemanticKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z]/g, "");
}

/**
 * Built-in table (normalized key → generator). Deliberately conservative:
 * only keys whose meaning is unambiguous across domains. Ambiguous ones
 * (`name`, `displayName` — person or company?) are left to the consumer via
 * the `semantics` option.
 */
export const DEFAULT_SEMANTICS: Readonly<Record<string, SemanticGenerator>> = {
  firstname: (f) => fast.firstName(f),
  prenom: (f) => fast.firstName(f),
  lastname: (f) => fast.lastName(f),
  surname: (f) => fast.lastName(f),
  fullname: (f) => fast.fullName(f),
  username: (f) => fast.username(f),
  email: (f) => fast.email(f),
  mail: (f) => fast.email(f),
  phone: (f) => fast.phoneNumber(f),
  telephone: (f) => fast.phoneNumber(f),
  mobile: (f) => fast.phoneNumber(f),
  city: (f) => fast.city(f),
  ville: (f) => fast.city(f),
  country: (f) => f.location.country(),
  pays: (f) => f.location.country(),
  address: (f) => fast.streetAddress(f),
  adresse: (f) => fast.streetAddress(f),
  street: (f) => fast.streetAddress(f),
  zipcode: (f) => fast.zipCode(f),
  postalcode: (f) => fast.zipCode(f),
  codepostal: (f) => fast.zipCode(f),
  company: (f) => fast.companyName(f),
  entreprise: (f) => fast.companyName(f),
  organization: (f) => fast.companyName(f),
  organisation: (f) => fast.companyName(f),
  jobtitle: (f) => fast.jobTitle(f),
  position: (f) => fast.jobTitle(f),
  poste: (f) => fast.jobTitle(f),
  description: (f) => fast.sentence(f),
  summary: (f) => fast.sentence(f),
  bio: (f) => fast.sentence(f),
  website: (f) => fast.url(f),
  color: (f) => fast.rgb(f),
  couleur: (f) => fast.rgb(f),
};

/** Generators by normalized key. A map: a key may be named `constructor`. */
export type SemanticTable = ReadonlyMap<string, SemanticGenerator>;

const defaults: SemanticTable = new Map(Object.entries(DEFAULT_SEMANTICS));

/**
 * The built-in table with the caller's on top, whose keys are normalized as
 * the entry keys are. A key set to `undefined` is taken out of the table.
 */
export function createSemanticTable(
  custom: Readonly<Record<string, SemanticGenerator | undefined>> = {},
): SemanticTable {
  const keys = Object.keys(custom);
  if (keys.length === 0) return defaults;
  const table = new Map(defaults);
  for (const key of keys) {
    const generator = custom[key];
    const normalized = normalizeSemanticKey(key);
    // No entry is looked up by a key without a letter from a to z.
    if (normalized === "") continue;
    if (generator === undefined) table.delete(normalized);
    else table.set(normalized, textOnly(key, generator));
  }
  return table;
}

/** Refuses what a generator without types may return. */
function textOnly(
  key: string,
  generator: SemanticGenerator,
): SemanticGenerator {
  return (faker) => {
    const value: unknown = generator(faker);
    if (typeof value === "string") return value;
    throw new TypeError(
      `the semantic generator "${key}" returned ${value === null ? "null" : typeof value} instead of a string`,
    );
  };
}
