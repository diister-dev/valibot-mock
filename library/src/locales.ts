/** The locales exported for convenience, each loaded from its own module. */
import type { Faker, LocaleDefinition } from "@faker-js/faker";
import { faker as ar } from "@faker-js/faker/locale/ar";
import { faker as base } from "@faker-js/faker/locale/base";
import { faker as da } from "@faker-js/faker/locale/da";
import { faker as de } from "@faker-js/faker/locale/de";
import { faker as en } from "@faker-js/faker/locale/en";
import { faker as es } from "@faker-js/faker/locale/es";
import { faker as fi } from "@faker-js/faker/locale/fi";
import { faker as fr } from "@faker-js/faker/locale/fr";
import { faker as it } from "@faker-js/faker/locale/it";
import { faker as ja } from "@faker-js/faker/locale/ja";
import { faker as ko } from "@faker-js/faker/locale/ko";
import { faker as nl } from "@faker-js/faker/locale/nl";
import { faker as pl } from "@faker-js/faker/locale/pl";
import { faker as ru } from "@faker-js/faker/locale/ru";
import { faker as sv } from "@faker-js/faker/locale/sv";
import { faker as th } from "@faker-js/faker/locale/th";
import { faker as tr } from "@faker-js/faker/locale/tr";
import { faker as zh } from "@faker-js/faker/locale/zh_CN";

/**
 * The definitions of a locale alone. Its module only gives an instance, where
 * they are merged with those it falls back on: left there, the English ones
 * would hide the second locale of a list. The calls are marked as pure for
 * bundlers to leave out the locales nobody reads.
 */
function definitionsOf(faker: Faker, fallback: Faker = en): LocaleDefinition {
  const own: Record<string, Record<string, unknown>> = {};
  for (const [category, entries] of Object.entries(faker.rawDefinitions)) {
    const others = fallback.rawDefinitions[category] ?? {};
    const kept = Object.entries(entries ?? {}).filter(
      // Metadata are the locale's own, even those that say the same.
      ([name, value]) => category === "metadata" || value !== others[name],
    );
    if (kept.length > 0) own[category] = Object.fromEntries(kept);
  }
  return own;
}

/**
 * Common Faker.js locale definitions, for the `faker.locale` option. Any other
 * locale of `@faker-js/faker` works there too.
 *
 * @example
 * ```ts
 * import * as v from "valibot";
 * import { createMockGenerator, locales } from "@diister/valibot-mock";
 *
 * // One locale, or several in order of preference.
 * createMockGenerator(v.object({ city: v.string() }), {
 *   faker: { locale: [locales.de, locales.nl] },
 * });
 * ```
 */
export const locales = {
  /** English locale */
  en: /* @__PURE__ */ definitionsOf(en, base) as LocaleDefinition,
  /** French locale */
  fr: /* @__PURE__ */ definitionsOf(fr) as LocaleDefinition,
  /** Spanish locale */
  es: /* @__PURE__ */ definitionsOf(es) as LocaleDefinition,
  /** German locale */
  de: /* @__PURE__ */ definitionsOf(de) as LocaleDefinition,
  /** Italian locale */
  it: /* @__PURE__ */ definitionsOf(it) as LocaleDefinition,
  /** Russian locale */
  ru: /* @__PURE__ */ definitionsOf(ru) as LocaleDefinition,
  /** Japanese locale */
  ja: /* @__PURE__ */ definitionsOf(ja) as LocaleDefinition,
  /** Korean locale */
  ko: /* @__PURE__ */ definitionsOf(ko) as LocaleDefinition,
  /** Chinese (Simplified) locale */
  zh: /* @__PURE__ */ definitionsOf(zh) as LocaleDefinition,
  /** Arabic locale */
  ar: /* @__PURE__ */ definitionsOf(ar) as LocaleDefinition,
  /** Dutch locale */
  nl: /* @__PURE__ */ definitionsOf(nl) as LocaleDefinition,
  /** Swedish locale */
  sv: /* @__PURE__ */ definitionsOf(sv) as LocaleDefinition,
  /** Danish locale */
  da: /* @__PURE__ */ definitionsOf(da) as LocaleDefinition,
  /** Finnish locale */
  fi: /* @__PURE__ */ definitionsOf(fi) as LocaleDefinition,
  /** Polish locale */
  pl: /* @__PURE__ */ definitionsOf(pl) as LocaleDefinition,
  /** Turkish locale */
  tr: /* @__PURE__ */ definitionsOf(tr) as LocaleDefinition,
  /** Thai locale */
  th: /* @__PURE__ */ definitionsOf(th) as LocaleDefinition,
} as const;
