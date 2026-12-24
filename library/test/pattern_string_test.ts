import { test } from "node:test";
import * as v from "valibot";
import {
  assert,
  assertEquals,
  assertNotEquals,
  assertStringIncludes,
  assertThrows,
} from "./+assert.ts";
import {
  planString,
  type StringConstraints,
  type StringPlan,
} from "../src/pattern-string.ts";

/** A small seeded generator, so that a failure can be replayed. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

interface Extra extends Partial<Omit<StringConstraints, "patterns">> {
  startsWith?: string;
  endsWith?: string;
  includes?: string[];
}

const escaped = (text: string) => text.replace(/[.+/]/g, "\\$&");

/** Fixed parts are patterns like the others. */
const constraints = (
  patterns: RegExp | readonly RegExp[],
  { startsWith, endsWith, includes = [], ...extra }: Extra = {},
): StringConstraints => ({
  patterns: [
    ...(patterns instanceof RegExp ? [patterns] : patterns),
    ...(startsWith ? [new RegExp(`^${escaped(startsWith)}`)] : []),
    ...(endsWith ? [new RegExp(`${escaped(endsWith)}$`)] : []),
    ...includes.map((text) => new RegExp(escaped(text))),
  ],
  minLength: 0,
  maxLength: undefined,
  softMaxLength: 20,
  ...extra,
});

function planned(input: StringConstraints): StringPlan {
  const result = planString(input);
  assert("plan" in result, `${input.patterns}: ${JSON.stringify(result)}`);
  return result.plan;
}

const infeasible = (input: StringConstraints): string => {
  const result = planString(input);
  assert("infeasible" in result, `expected no plan for ${input.patterns}`);
  return result.infeasible;
};

function satisfies(text: string, input: StringConstraints): boolean {
  return (
    text.length >= input.minLength &&
    text.length <= (input.maxLength ?? Number.POSITIVE_INFINITY) &&
    input.patterns.every(({ source, flags }) =>
      new RegExp(source, flags.replace(/[gy]/g, "")).test(text),
    )
  );
}

/** Draws `count` strings, none of which may be missed or wrong. */
function draws(input: StringConstraints, count = 40, seed = 1): string[] {
  const plan = planned(input);
  const random = seeded(seed);
  return Array.from({ length: count }, () => {
    const text = plan.draw(random);
    assert(text !== null, `missed draw for ${input.patterns}`);
    assert(
      satisfies(text, input),
      `invalid draw for ${input.patterns}: ${JSON.stringify(text)}`,
    );
    return text;
  });
}

/** For what the compiler target or the linter refuses in a literal. */
const regex = (source: string, flags = "") => new RegExp(source, flags);

/**
 * Patterns with strings that match them. The lengths of the witnesses are
 * therefore reachable, whatever the engine believes.
 */
const CORPUS: Record<string, Array<[RegExp, ...string[]]>> = {
  "valibot's own": [
    [v.BASE64_REGEX, "", "TWFuTWFuTWFuTWFuTWFuTWFu"],
    [v.CUID2_REGEX, "a", "tz4a98xxat96iws9zmbrgj3a"],
    [v.DECIMAL_REGEX, "1", "-1234567890123456789012.5"],
    [v.DOMAIN_REGEX, "a.fr", "www.a-rather-long-example-domain.example.com"],
    [v.EMAIL_REGEX, "a@b.co", "firstname.lastname+tag@mail.example-corp.com"],
    [v.EMOJI_REGEX, "\u{1F600}", "\u{1F600}\u{1F600}\u{1F600}"],
    [v.HEX_COLOR_REGEX, "#fff", "#aabbccdd"],
    [v.IMEI_REGEX, "123456789012345", "12-345678-901234-5"],
    [v.IP_REGEX, "::", "2001:0db8:85a3:0000:0000:8a2e:0370:7334"],
    [v.ISO_TIMESTAMP_REGEX, "2024-01-31T10:20:30Z"],
    [v.MAC_REGEX, "001a.2b3c.4d5e", "00:1a:2b:3c:4d:5e:6f:70"],
    [v.RFC_EMAIL_REGEX, "a@b", "john.doe@mail.example-corp.example.com"],
    [v.SLUG_REGEX, "a", "a-long-slug-with-many-words-in-it"],
    [v.ULID_REGEX, "01ARZ3NDEKTSV4RRFFQ69G5FAV"],
    [v.UUID_REGEX, "550e8400-e29b-41d4-a716-446655440000"],
  ],
  "everyday patterns": [
    [/^\+[1-9]\d{1,14}$/, "+12", "+14155552671"],
    [/^(?:(?:\+|00)33|0)\s*[1-9](?:[\s.-]*\d{2}){4}$/, "0612345678"],
    [/^[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7} ?[A-Z0-9]{1,4}$/, "FR761234123412"],
    [/^(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}$/, "123-45-6789"],
    [/^<([a-z]+)>[^<]*<\/\1>$/, "<b></b>", "<strong>text</strong>"],
    [/^(["'])[^"']*\1$/, "''", '"some longer quoted text"'],
    [/^(?!.*__)[a-z][a-z0-9_]{2,29}$/, "abc", "a_name_with_30_characters_here"],
    [/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/, "a".repeat(32), "a".repeat(64)],
    [
      /^https?:\/\/(?:www\.)?[-\w@:%.+~#=]{1,256}\.[a-z()]{1,6}\b[-\w()@:%+.~#?&/=]*$/,
      "http://a.b",
      "https://www.example.com/path?x=1&y=2",
    ],
    [
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,}$/,
      "abcdeF1!",
      "abcdefghijklmnopqrstuvF1!",
    ],
    [/^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])(?!.*\s).{8,15}$/, "abcdeF12"],
  ],
  "character classes": [
    [/^[\D]{4}$/, "abcd"],
    [/^[^\D]{4}$/, "1234"],
    [/^[^\W_]{4}$/, "abcd"],
    [/^\W{4}$/, "!!!!"],
    [/^[Z-\]]{2}$/, "Z]"],
    [/^[\^-a]{2}$/, "^a"],
    [/^[+--]{2}$/, "+-"],
    [regex("^[^]{2}$"), "ab"],
    [/^[\b]\cA\0\x41\u20ac$/, "\b\x01\0A€"],
    [/^a[\n]b$/, "a\nb"],
    [/^a{b}$/, "a{b}"],
    [/^[/]a+$/, "/a"],
    [/^([a-z])\1$/i, "aa"],
    [/^[^a-z]{3}$/i, "123"],
    [/^a.b$/s, "a\nb"],
  ],
  "beyond ASCII": [
    [/^\p{Lu}\p{Ll}+(?:[ -]\p{Lu}\p{Ll}+)*$/u, "Jean", "Jean-Pierre Dupont"],
    [/^\P{L}{3}$/u, "123"],
    [/^[^\p{L}]+$/u, "1", "1234567890123456789012345"],
    [/^[à-ÿ]{4}$/, "éàèù"],
    [/^[\u4e00-\u9fa5]{2,4}$/, "中文"],
    [/^[а-яё]+$/i, "я", "абвгдежзийклмнопрстуфхцчшщ"],
    [/^\p{Script=Greek}+$/u, "αβγ"],
    [/^[\u{1F600}-\u{1F64F}]+$/u, "😀"],
    [/^[a😀]+$/u, "a", "😀😀a"],
    [/^😀$/, "😀"],
    [regex("^[\\p{L}--[a-z]]+$", "v"), "ABC"],
    [regex("^[\\w&&\\d]+$", "v"), "123"],
  ],
  "groups and references": [
    [/^(?<y>\d{4})-(?<m>0[1-9]|1[0-2])$/, "2024-01"],
    [/^(?<q>['"])\w+\k<q>$/, "'a'", "'abcdefghijklmnopqrstuvwxyz'"],
    [/^\d{4}([-/.])\d{2}\1\d{2}$/, "2024-01-31"],
    [/^(?:(a)|(b))\2$/, "bb"],
    [/^((a|b)c)\2$/, "aca"],
    [/^(?:(a|bb)\1,)+$/, "aa,", "aa,aa,aa,"],
    [/^(a)(b)(c)(d)(e)(f)(g)(h)(i)([xy])\10$/, "abcdefghixx"],
    [/^(.)(?=.*\1$).{4}$/, "abcda"],
  ],
  "anchors and lookarounds": [
    [/abc/, "abc", "xxxxxxxxxxxxxxxxxxxxxxxabcxx"],
    [/^[A-Z]{2}/, "AB", "ABcdefghijkl"],
    [/\.pdf$/i, ".pdf", "some-document.pdf"],
    [/(^|\s)foo(\s|$)/, "foo", "one foo two foo three"],
    [/\bfoo\b/, "foo", "some words, then foo, then more"],
    [/^a\Bb$/, "ab"],
    [regex(""), "", "aaaaaaaaaa"],
    [/^$|^\d{5}$/, "", "75001"],
    [/^a$\n^b$/m, "a\nb"],
    [/^foo$/m, "foo"],
    [/^\d+(?=px)px$/, "1px", "12345678901234567890123px"],
    [/^\d+(?=px)/, "1px", "12345678901234567890123px, or so"],
    [/(?<=\$)\d+/, "$1", "it costs $123 or so"],
    [/^(?!-)[a-z\d-]{1,63}(?<!-)$/, "a", "a-long-label-with-many-parts"],
    [/^(?!admin$|root$)[a-z]{4,5}$/, "abcd"],
    [/^(?=.{8,12}$)[a-z]+(?:-[a-z]+)*$/, "abcdefgh", "abc-def-ghij"],
  ],
  "length arithmetic": [
    [/^(?:[a-z]{3}|[a-z]{40})$/, "abc", "a".repeat(40)],
    [/^(?:[a-z]{7})+$/, "a".repeat(7), "a".repeat(49)],
    [/^a?b?c?d?e?f?g?h?$/, "", "abcdefgh"],
    [/^(?:a|bcd|efghi){5}$/, "aaaaa", "efghiefghiefghiefghibcd"],
    [/^\/(?:[^/]+\/)*$/, "/", "/a/long/folder/path/of/things/"],
    [/^(?:a|)*$/, "", "aaa"],
  ],
};

for (const [name, entries] of Object.entries(CORPUS)) {
  test(`every draw is valid, at any reachable length: ${name}`, () => {
    for (const [pattern, ...witnesses] of entries) {
      draws(constraints(pattern));
      for (const { length } of witnesses) {
        draws(constraints(pattern, { minLength: length, maxLength: length }));
        draws(constraints(pattern, { minLength: length }), 10);
        draws(constraints(pattern, { maxLength: length }), 10);
      }
    }
  });
}

test("several patterns, a prefix, a suffix and parts hold together", () => {
  const cases: StringConstraints[] = [
    constraints([/[A-Z]/, /[a-z]/, /[0-9]/]),
    constraints([/[A-Z]/, /[a-z]/, /[0-9]/], { maxLength: 3 }),
    constraints([/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/], { maxLength: 4 }),
    constraints([/^[a-z0-9-]+$/, /^[a-z]/, /[a-z0-9]$/]),
    constraints([/^.{4,8}$/, /^[a-z]+\d$/]),
    constraints(/^[a-z0-9_]+$/, { startsWith: "usr_" }),
    constraints(/^[a-z]+_[a-z0-9]+$/, { startsWith: "usr_" }),
    constraints(/^[\w.]+$/, { startsWith: "a", endsWith: ".ts" }),
    constraints(/^[a-z@.]+$/, { includes: ["@", ".com"] }),
    constraints(/^.+$/u, { startsWith: "😀" }),
    constraints(/^.+$/, { startsWith: "😀" }),
    constraints([], { startsWith: "ab", endsWith: "bc", maxLength: 3 }),
    constraints([], { minLength: 5, maxLength: 9 }),
    // An end of the text, a line break and accents are not free text.
    constraints(/^(?:-|$)/, { endsWith: "1" }),
    constraints([/\n{2,}$/, /.{2}/], { minLength: 6, maxLength: 9 }),
    constraints([/^[À-ÿa-z]+$/, /^[ -~]*$/]),
  ];
  for (const input of cases) draws(input);
});

test("an empty group within a repetition still has its say", () => {
  draws(constraints(/^(?:((?=\B))a*b?)*$/), 200);
});

test("what lookaheads alone ask for is brought together", () => {
  const password = [
    /(?=.*[a-z])/,
    /(?=.*[A-Z])/,
    /(?=.*\d)/,
    /(?=.*[!@#$%^&*])/,
  ];
  draws(constraints(password, { minLength: 8 }), 200);
  draws(constraints([/(?=.*[a-z])(?=.*[A-Z])/, /(?=\D*\d)/, /^.{8,}$/]), 200);
});

test("a pattern longer than maxLength is infeasible, and says by how much", () => {
  const wording = (min: number, max: number) =>
    `the pattern needs at least ${min} characters, maxLength is ${max}`;
  assertEquals(
    infeasible(constraints(/^[0-9A-Z]{26}$/, { maxLength: 10 })),
    wording(26, 10),
  );
  // The minimum only shows once the backreference has a length.
  assertEquals(
    infeasible(constraints(/^(\w{5})\1$/, { maxLength: 8 })),
    wording(10, 8),
  );
  assertEquals(
    infeasible(constraints([/^\w+$/, /^.{12,}$/], { maxLength: 11 })),
    wording(12, 11),
  );
});

test("other impossible bounds are infeasible too", () => {
  assertEquals(
    infeasible(constraints(/^\d{5}$/, { minLength: 7 })),
    "the pattern allows at most 5 characters, minLength is 7",
  );
  assertEquals(
    infeasible(constraints(/^\w+$/, { minLength: 5, maxLength: 3 })),
    "minLength 5 exceeds maxLength 3",
  );
  infeasible(constraints(/^(?:\w{7})+$/, { minLength: 8, maxLength: 13 }));
  infeasible(constraints([/^\d{5}$/, /^\d{7}$/]));
  infeasible(constraints(/^a+$/, { startsWith: "aaaaa", maxLength: 4 }));
  infeasible(constraints(regex("^[]$")));
});

test("a contradiction misses, quickly and without throwing", () => {
  const started = Date.now();
  for (const input of [
    constraints(/^(?=a)b$/),
    constraints([/^a+$/, /^b+$/]),
    constraints(/^[a-z]+$/, { endsWith: "1" }),
    constraints([v.EMAIL_REGEX, /^https?:\/\/.+/]),
    constraints(v.EMAIL_REGEX, { minLength: 200, endsWith: "!" }),
    // Matching takes exponential time, on the one string there is to try.
    constraints(/^(a+)+(?<!aa)$/, { minLength: 20, maxLength: 20 }),
    constraints(/^\d{30}[a-z]*$/, { includes: ["-", "+"], endsWith: "1" }),
  ]) {
    const plan = planned(input);
    const random = seeded(1);
    for (let i = 0; i < 50; i++) assertEquals(plan.draw(random), null);
  }
  assert(Date.now() - started < 1000, `too slow: ${Date.now() - started}ms`);
});

test("lengths spread over the whole range", () => {
  const spread = (input: StringConstraints) => {
    const counts = new Map<number, number>();
    for (const { length } of draws(input, 1000)) {
      counts.set(length, (counts.get(length) ?? 0) + 1);
    }
    return counts;
  };
  for (const [input, lo, hi] of [
    [constraints(/^[a-z]+$/), 1, 20],
    [constraints(/^[a-z]+$/, { minLength: 5, maxLength: 14 }), 5, 14],
    [constraints(v.CUID2_REGEX, { minLength: 24, maxLength: 32 }), 24, 32],
    [constraints(v.SLUG_REGEX), 1, 20],
    [constraints(/^[A-Z][a-z]+ [A-Z][a-z]+$/), 5, 20],
    [constraints(/^(?=.*\d)[a-z\d]{8,}$/), 8, 20],
  ] as Array<[StringConstraints, number, number]>) {
    const counts = spread(input);
    assertEquals(Math.min(...counts.keys()), lo);
    assertEquals(Math.max(...counts.keys()), hi);
    assertEquals(counts.size, hi - lo + 1);
    const share = Math.max(...counts.values()) / 1000;
    assert(share < 2.5 / counts.size, `${input.patterns}: ${share}`);
  }
});

test("free text turns to punctuation when a pattern rules words out", () => {
  const input = constraints(/^(?!\w+$)/, { minLength: 3 });
  const plan = planned(input);
  const random = seeded(1);
  const found = Array.from({ length: 50 }, () => plan.draw(random)).filter(
    (text) => text !== null,
  );
  assert(found.length > 25 && found.every((text) => satisfies(text, input)));
});

test("the soft maximum only gives way to what the pattern needs", () => {
  const longest = (input: StringConstraints) =>
    Math.max(...draws(input).map((text) => text.length));
  assertEquals(longest(constraints(/^[a-z]+$/, { maxLength: 65_535 })), 20);
  assertEquals(
    longest(constraints(/^[a-z]+$/, { minLength: 24, maxLength: 1024 })),
    24,
  );
  assertEquals(longest(constraints(/^[a-z]{30}[a-z]*$/)), 30);
  assertEquals(longest(constraints(/^[a-z]+$/, { minLength: 40 })), 40);
  assertEquals(longest(constraints(/^(?:[a-z]{7})+$/, { minLength: 20 })), 21);
});

test("both long and short branches are drawn", () => {
  const lengths = new Set(
    draws(constraints(/^(?:[a-f\d]{32}|[a-f\d]{64})$/)).map((s) => s.length),
  );
  assertEquals(
    [...lengths].sort((a, b) => a - b),
    [32, 64],
  );
});

test("values read like text, and still cover their class", () => {
  for (const pattern of [/^.+$/, /^[^/]+$/, /^\S+$/, /^[\s\S]+$/, /^\D+$/]) {
    const text = draws(constraints(pattern), 300).join("");
    assert(/^[\x20-\x7e]*$/.test(text), `${pattern}: not printable`);
    assert(/[^A-Za-z0-9]/.test(text), `${pattern}: no punctuation`);
    const readable = text.replace(/[^A-Za-z0-9]/g, "").length;
    assert(readable > 0.6 * text.length, `${pattern}: ${text.slice(0, 80)}`);
  }
  const names = draws(constraints(/^[A-Za-zÀ-ÖØ-öø-ÿ' -]+$/), 200).join("");
  assert(/[À-ÿ]/.test(names) && /[A-Z]/.test(names) && /[a-z]/.test(names));
  // Every digit of a small class comes out.
  assertEquals(new Set(draws(constraints(/^\d{10}$/)).join("")).size, 10);
});

test("the other case is for when something asks for it", () => {
  for (const text of draws(constraints(/^[a-f\d]{8}(?:AM|pm)$/i))) {
    assert(/^[a-f\d]{8}(?:AM|pm)$/.test(text), text);
  }
  draws(constraints([/^[a-z]{10}$/i, /[A-Z]/]));
});

test("some draws put text around a pattern that is not anchored", () => {
  // Most values are the pattern's own, which reads best; but a check asking
  // for a longer string must have a chance.
  for (const [pattern, own] of [
    [/\d/, 1],
    [/[A-Z]{3}/, 3],
    [/^[A-Z]{2}/, 2],
    [/\d{4}-\d{2}-\d{2}/, 10],
  ] as const) {
    const texts = draws(constraints(pattern), 400);
    const bare = texts.filter(({ length }) => length === own).length;
    assert(bare > 250 && bare < 350, `${pattern}: ${bare} of 400 are bare`);
    assert(texts.every((text) => /^[-A-Za-z\d]{1,20}$/.test(text)));
  }
  for (const text of draws(constraints(/\d/, { maxLength: 1 }))) {
    assertEquals(text.length, 1);
  }
  // On its own, a constant would be the same string every time.
  for (const pattern of [/^https:\/\//, /\.pdf$/]) {
    assert(new Set(draws(constraints(pattern))).size > 20);
  }
});

test("constraints that need more room together than apart find it", () => {
  const cases: Array<[StringConstraints, number]> = [
    [constraints(/^[0-9a-f]{40}(-dirty)?$/, { endsWith: "-dirty" }), 46],
    [
      constraints(/^\/uploads\/[a-f0-9]{32}(\.\w+)?$/, { endsWith: ".png" }),
      45,
    ],
    [constraints([/foo-\d{6}/, /bar-\d{8}/]), 22],
    [constraints(/^[a-z]+_[a-z0-9]{24}$/, { startsWith: "usr_" }), 28],
    [constraints(v.ISO_TIMESTAMP_REGEX, { endsWith: "+02:00" }), 25],
    [constraints(/^(?=.*foo-\d{6})(?=.*bar-\d{8}).+$/), 22],
  ];
  for (const [input, shortest] of cases) {
    const lengths = draws(input).map((text) => text.length);
    assertEquals(Math.min(...lengths), shortest, String(input.patterns));
    assert(Math.max(...lengths) <= shortest + 6, String(input.patterns));
  }
});

test("strings of any reasonable length are drawn, others refused", () => {
  const long = constraints(/^(?:abc|abcdefg)*$/, { minLength: 5000 });
  assert(draws(long, 2)[0]!.length >= 5000);
  // However deep the calls of the runtime may go.
  const ended = [/^[a-z ]+\.$/, /end\.$/, /^(?!.*zz)/];
  draws(constraints(ended, { minLength: 60_000 }), 2);
  assertStringIncludes(
    infeasible(constraints(/^\w+$/, { minLength: 500_000 })),
    "not supported",
  );
});

/** Distinct words of `length` letters, as an alternation. */
const words = (count: number, length: number) =>
  Array.from({ length: count }, (_, i) =>
    i
      .toString(26)
      .padStart(length, "0")
      .replace(/./g, (c) => String.fromCharCode(97 + Number.parseInt(c, 26))),
  ).join("|");

test("lists of thousands of words are drawn", () => {
  for (const [count, length] of [
    [4000, 8],
    [2000, 16],
  ] as const) {
    draws(constraints(regex(`^(?:${words(count, length)})$`)));
    draws(constraints(regex(words(count, length))));
  }
});

test("accented letters are the ones that names have", () => {
  for (const pattern of [
    /^[\p{L} '-]+$/u,
    /^\p{Lu}\p{Ll}+$/u,
    /^[A-Za-zÀ-ž]+$/,
  ]) {
    const text = draws(constraints(pattern), 300).join("");
    const accented = text.replace(/[ -~]/g, "");
    assert(accented.length > 50, `${pattern}: ${accented}`);
    assert(!/[ſŉĸŀĳŧŋ]/i.test(accented.replace(/s/gi, "")), accented);
  }
});

test("the same random sequence gives the same strings, whatever ran before", () => {
  const inputs = [
    constraints(/^(?:(a)|b)([cd])-\2$/),
    constraints(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z\d]{8,}$/),
    constraints([/[A-Z]/, /[a-z]/, /[0-9]/, /^\S+$/]),
    constraints(/^<([a-z]+)>[^<]*<\/\1>$/),
    constraints(v.EMAIL_REGEX),
    constraints(/\d/),
  ];
  const first = inputs.map((input) => draws(input, 10, 42));
  for (const input of inputs) draws(input, 200, 7);
  assertEquals(
    inputs.map((input) => draws(input, 10, 42)),
    first,
  );
  assertNotEquals(draws(inputs[4]!, 10, 43), first[4]);
});

test("plans outlive the cache, which is bounded", () => {
  const input = constraints(/^[a-z]+\d$/);
  const plan = planned(input);
  assertEquals(planned(constraints(/^[a-z]+\d$/)), plan);
  assertNotEquals(planned(constraints(/^[a-z]+\d$/, { maxLength: 5 })), plan);
  const before = plan.draw(seeded(9));
  for (let i = 0; i < 600; i++) planned(constraints(new RegExp(`^a{${i}}$`)));
  assert(planned(input) !== plan, "the oldest plan should be gone");
  assertEquals(plan.draw(seeded(9)), before);
  assertEquals(planned(input).draw(seeded(9)), before);
});

test("a plan that failed for want of stack is made again", () => {
  const input = constraints(/^(?:stack(?:-[a-z]+)*)$/);
  const reasons = new Set<string>();
  const dive = (): void => {
    try {
      dive();
    } finally {
      if (reasons.size === 0) {
        const result = planString(input);
        if ("infeasible" in result) reasons.add(result.infeasible);
      }
    }
  };
  assertThrows(dive, RangeError);
  draws(input);
});

test("global and sticky patterns keep no state", () => {
  const pattern = /^[a-z]+$/g;
  draws(constraints(pattern));
  assertEquals(pattern.lastIndex, 0);
  for (const text of draws(constraints(/abc\d/y, { minLength: 8 }))) {
    assert(text.startsWith("abc"), text);
  }
});

test("large counts, deep nesting and long minimums stay cheap", () => {
  const started = Date.now();
  const nested = (depth: number) =>
    new RegExp(`^${"(?:a".repeat(depth)}${")".repeat(depth)}$`);
  draws(constraints(/^(?:a|bcd){1000}$/), 5);
  draws(constraints(/^(?:(?:a|b){100}){60}$/), 5);
  draws(constraints(/^(?:a|b){8000}$/), 5);
  draws(constraints(/^(?:ab|cdef){3000}$/), 5);
  draws(constraints(/^(?:a|b){0,4294967295}$/), 5);
  draws(constraints(v.SLUG_REGEX, { minLength: 20_000 }), 2);
  draws(constraints([/[A-Z]/, /[a-z]/, /\d/], { minLength: 5000 }), 2);
  draws(constraints(nested(200)), 2);
  assertStringIncludes(infeasible(constraints(nested(20_000))), "unsupported");
  assertStringIncludes(
    infeasible(constraints(/^(?:(?:a{9999}){9999}){9999}$/)),
    "not supported",
  );
  infeasible(constraints(/^a{4294967295}$/, { maxLength: 10 }));
  assert(Date.now() - started < 1000, `too slow: ${Date.now() - started}ms`);
});

test("what planning may cost is bounded", () => {
  const costly = constraints(/^(?:ab|cdef){8000}$/, { minLength: 20_000 });
  assertStringIncludes(infeasible(costly), "too large");
});

test("a pattern whose matcher backtracks is not matched in vain", () => {
  // A failing match takes exponential time: one rejected draw would hang.
  const started = Date.now();
  draws(constraints(/^(\w|\w\w)*\W$/, { minLength: 45, maxLength: 45 }), 20);
  draws(constraints(/^(?:a+)+$/, { minLength: 60 }), 20);
  assert(Date.now() - started < 500, `too slow: ${Date.now() - started}ms`);
});
