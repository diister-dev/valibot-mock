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
  firstname: fast.firstName,
  prenom: fast.firstName,
  lastname: fast.lastName,
  surname: fast.lastName,
  fullname: fast.fullName,
  username: fast.username,
  email: fast.email,
  mail: fast.email,
  phone: fast.phoneNumber,
  telephone: fast.phoneNumber,
  mobile: fast.phoneNumber,
  city: fast.city,
  ville: fast.city,
  country: (f) => f.location.country(),
  pays: (f) => f.location.country(),
  address: fast.streetAddress,
  adresse: fast.streetAddress,
  street: fast.streetAddress,
  zipcode: fast.zipCode,
  postalcode: fast.zipCode,
  codepostal: fast.zipCode,
  company: fast.companyName,
  entreprise: fast.companyName,
  organization: fast.companyName,
  organisation: fast.companyName,
  jobtitle: fast.jobTitle,
  position: fast.jobTitle,
  poste: fast.jobTitle,
  description: fast.sentence,
  summary: fast.sentence,
  bio: fast.sentence,
  website: fast.url,
  color: fast.rgb,
  couleur: fast.rgb,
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
