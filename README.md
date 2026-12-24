# @diister/valibot-mock

> Mock data generator for Valibot schemas

Hand it a [Valibot](https://valibot.dev) schema, get back values the schema
accepts. They come from [Faker.js](https://fakerjs.dev), follow the names of your
fields, and agree with each other: an `email` made from the `firstName`, an
`endDate` after its `startDate`.

## 🚀 Installation

```bash
# npm / pnpm / yarn / bun
npm install @diister/valibot-mock valibot

# Deno
deno add jsr:@diister/valibot-mock npm:valibot
```

`valibot` is a **peer dependency**: the generator reads the very schemas you hand
it, so it has to use your copy of valibot.

It runs on Bun, Deno and Node.js `^20.19 || ^22.13 || ^23.5 || >=24`, the versions
that `@faker-js/faker` supports.

## 💡 Basic example

```ts
import * as v from "valibot";
import { createMockGenerator } from "@diister/valibot-mock";

const UserSchema = v.object({
  id: v.pipe(v.string(), v.regex(/^user:[A-Z0-9]{8}$/)),
  firstName: v.string(),
  lastName: v.string(),
  email: v.pipe(v.string(), v.email()),
  age: v.pipe(v.number(), v.integer(), v.minValue(18)),
  status: v.picklist(["active", "inactive"]),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
  bio: v.optional(v.string())
});

const users = createMockGenerator(UserSchema);

users.generate();
// {
//   id: "user:PAIWW471",
//   firstName: "Jena",
//   lastName: "Padberg",
//   email: "Jena.Padberg55@hotmail.com",
//   age: 44,
//   status: "active",
//   createdAt: "2024-12-08T18:43:14.782Z"
// }

users.generateMany(5); // an array of five
```

⚠️ The email addresses look real, `gmail.com` and the like, and may belong to
someone. Never send mail to them, or [use `example.com`](#safe-email-addresses).

## 🍳 Recipes

### A generator of your own for a field

Attach `fake()` to a schema. It receives the Faker.js instance, and a context whose
`path` tells where the value goes:

```ts
import * as v from "valibot";
import { createMockGenerator, fake } from "@diister/valibot-mock";

const ProductSchema = v.object({
  label: v.pipe(v.string(), v.maxLength(50), fake((faker) => faker.commerce.productName())),
  ref: v.pipe(v.string(), fake((faker, { path }) => `${path}-${faker.string.uuid()}`))
});

createMockGenerator(ProductSchema).generate();
```

TypeScript does not check the type that `fake()` returns. The schema does, when
the value is generated.

### Safe email addresses

```ts
import * as v from "valibot";
import { createMockGenerator, fake } from "@diister/valibot-mock";

const Email = v.pipe(v.string(), v.email(), fake((faker) => faker.internet.exampleEmail()));

createMockGenerator(v.object({ email: Email, contact: v.nullable(Email) })).generate();
```

### Foreign keys

`resolve` answers for any node of the schema, or returns `SKIP`. Compare
`node.schema` with a schema you reuse to answer wherever it appears:

```ts
import * as v from "valibot";
import { createMockGenerator, SKIP } from "@diister/valibot-mock";

const UserId = v.pipe(v.string(), v.uuid());
const User = v.object({ id: UserId, firstName: v.string() });
const Post = v.object({
  authorId: UserId,
  reviewerId: v.nullable(UserId),
  likedBy: v.array(UserId)
});

const ids = createMockGenerator(User).generateMany(3).map((user) => user.id);

const posts = createMockGenerator(Post, {
  resolve: (node) =>
    node.schema === UserId ? node.faker.helpers.arrayElement(ids) : SKIP
});
posts.generateMany(10);
```

A schema piped again, `v.pipe(UserId, v.description("…"))`, is not recognised this way,
not even as that new schema: go by [`node.path`](#resolve) there.

### A typed factory

`generate` takes values for the top-level fields, and needs no `this`:

```ts
import * as v from "valibot";
import { createMockGenerator } from "@diister/valibot-mock";

const factory = <T extends v.GenericSchema>(schema: T) =>
  createMockGenerator(schema, { optionalProbability: 1 }).generate;

const makeUser = factory(v.object({ firstName: v.string(), role: v.picklist(["admin", "user"]) }));

makeUser({ role: "admin" }); // typed: `role: "boss"` does not compile
```

`generateMany(3, { role: "admin" })` gives the same values to every item, and
`generateMany(3, (index) => ({ … }))` those of each one.

Overrides replace fields of the finished value. They are **not validated**, and the
other fields do not follow: `generate({ firstName: "Zoe" })` keeps the email of
someone else. Answer from `resolve` instead for a value that is validated and that
the fields around it follow:

```ts
import * as v from "valibot";
import { createMockGenerator, SKIP } from "@diister/valibot-mock";

const Person = v.object({ firstName: v.string(), lastName: v.string(), email: v.string() });

createMockGenerator(Person, {
  resolve: ({ path }) => (path === "firstName" ? "Zoe" : SKIP)
}).generate(); // { firstName: "Zoe", lastName: "Abbott", email: "Zoe.Abbott9@gmail.com" }
```

Neither picks the option of a `variant`: overriding its `kind` leaves the fields of
the option that was drawn. Give the generator the schema of that option.

### Reproducible values

```ts
import * as v from "valibot";
import { createMockGenerator, locales } from "@diister/valibot-mock";

const Account = v.object({ firstName: v.string(), createdAt: v.date() });

createMockGenerator(Account, {
  faker: { seed: 42, refDate: "2026-01-01", locale: locales.fr }
}).generate();
```

- With a given version of the library, a seed gives the same values on every runtime.
- Dates are drawn around `refDate`. Without it, a seeded generator takes 2025-01-01,
  so that its values stay the same over time, and any other one the current time.
- Give each generator **a seed of its own**: two that share one draw the same ids.
- In snapshots, adding a field to a schema shifts the values drawn after it. Asking
  for more items does not: `generateMany(8)` starts with those of `generateMany(3)`.

### Full and minimal values

`optionalProbability: 1` fills every optional field, for a preview or a fixture, and
`0` leaves them all out. Checks and recursive schemas come first.

## 🎲 How values are chosen

For each node, the first of these that answers:

1. the [`resolve`](#resolve) hook of the generator;
2. the `fake()` attached to the schema;
3. what the schema asks for, and the name of the field within that.

### Names

Names are read in English and in French, however they are written: `firstName` and
`first_name` are the same. `price` is an amount with two decimals, `expiresAt` a date
to come. This serves strings, numbers, bigints, dates and ISO date strings, and items
take the name of the array, record, map or set that holds them.

- Most words are recognised at the end of a longer name: `customerEmail`,
  `billing_city`, `unitPrice`. Some mean something else there and are left alone, such
  as `skinColor` or `ageLimit`.
- A `name` depends on what is around it: `company.name`, `product.name`, a `name` next
  to an `email`.
- `country` and `state` follow the length asked for: `v.length(2)` gives a code.
- A text whose name says nothing is made of one to three neutral words, or of random
  characters when the name suggests a code (`id`, `token`, `number`…).
- A number is not negative, unless its name (`delta`) or the schema asks for it, with
  `v.minValue(-50)` for one. A maximum alone does not.

Fields of the same object agree: `fullName`, `email` and `username` with `firstName` and
`lastName`, `slug` with `title`, `maxPrice` with `minPrice`, `updatedAt` with every other
event, `subtotal` and `total` with the lines of an order, or with quantity, price, tax,
shipping and discount, and `page`, `totalPages` and `hasNext` with each other. Two
codes of a country agree, its name and its code do not.

Extend or replace these with `semantics`, or pass `false` to draw random characters and
numbers instead:

```ts
import * as v from "valibot";
import { createMockGenerator } from "@diister/valibot-mock";

const Line = v.object({ badge: v.string(), price: v.number(), city: v.string() });

createMockGenerator(Line, {
  semantics: {
    badge: (faker) => faker.string.alphanumeric(8).toUpperCase(),
    price: (faker) => faker.number.int({ min: 1, max: 9 }) * 100,
    city: undefined // no longer recognised
  }
});
```

Yours are used on plain fields of the type they return, not where the schema asks for a
format: one for `email` does not serve a `v.email()`, which takes a `fake()`. It serves
`customerEmail` too, but one for `price` does not serve `unitPrice`, a key of its own.

### Checks that link fields

A `check`, `partialCheck` or `rawCheck` that links fields is met, when it can be, by
adjusting those it reads: a confirmation equal to its password, a start before its end,
one field at least out of several, a total equal to the sum of its lines, unique ids,
references to the items of another list. This works whatever the fields are called.

What `fake()` and `resolve` supply is left as it is. A check may be called more often
than there are attempts.

### Transforms

`fake()` and `resolve` return what the schema takes as **input**, and its transforms are
then applied. A transform never receives a value it already transformed, but it may be
called more than once for one value: keep it free of side effects.

```ts
import * as v from "valibot";
import { createMockGenerator, fake } from "@diister/valibot-mock";

const Line = v.object({
  price: v.pipe(
    v.string(),
    v.decimal(),
    fake((faker) => faker.commerce.price()), // "12.50"
    v.transform(Number)
  )
});

createMockGenerator(Line).generate(); // { price: 12.5 }
```

## 🔧 Options

```ts
interface MockGeneratorOptions {
  faker?: {
    locale?: LocaleDefinition | LocaleDefinition[]; // In order of preference, then English
    seed?: number;                  // Same seed, same values
    refDate?: Date | string | number; // "Now" for generated dates
    randomizer?: Randomizer;
  };
  optionalProbability?: number;     // How often optional fields are there, 0 to 1
                                    // (default: 0.5, 1/3 for `nullish`)
  defaultArrayMaxLength?: number;   // Max array size (default: 10; 5 for sets, maps and records)
  defaultStringMaxLength?: number;  // Max size of a text nothing describes (default: 20)
  maxAttempts?: number;             // Max attempts per value (default: 100)
  maxRegexAttempts?: number;        // Max draws for a regex-backed string (default: 50)
  semantics?:                       // See "Names"
    | false
    | Readonly<Record<string, SemanticGenerator<SemanticValue> | undefined>>;
  resolve?: (node: ResolveNode) => unknown; // See "resolve"
}
```

A larger minimum written in the schema wins over the two `default…MaxLength`; a larger
maximum does not make values longer. `defaultArrayMaxLength`, when given, applies to
sets, maps and records too.

`createMockGenerator` throws a `RangeError` for an invalid number or date, and a
`TypeError` for a `locale` given by its name or a semantic that is not a function. Fewer
than 1 attempt means 1.

## 📖 API

### `createMockGenerator(schema, options?)`

Returns `generate(overrides?)` and `generateMany(count, overrides?)`. Overrides are for
schemas that produce a plain object; others throw.

All the synchronous schemas of Valibot are supported. An optional field that is absent
has no key at all. Recursive schemas are bounded: past a small depth, they get empty
collections, absent values and the options that do not recurse.

The package also exports `DEFAULT_SEMANTICS`, the built-in generators for strings by key,
and `normalizeSemanticKey`, which turns `"First-Name"` into the key `"firstname"`.

### `resolve`

The hook is called for every node, at any depth, with its `schema`, its `path` and the
`faker` of the generator. Draw from that one to keep a seed reproducible. The value is
validated, and what is below the node is not visited. A wrapper (`optional`, `nullable`,
`union`…) is offered before what it wraps, at the same path.

| Node | `path` |
| --- | --- |
| Root | `""` |
| Object field | `customer.id` |
| Array or tuple item | `items.0.sku` |
| Record value | `prices.<key>` |
| Map or set item | `tags.0` |
| Record or map key | the path of the record or map |

For an `intersect`, the hook is offered the intersect, then the single schema its options
combine into, then the fields of that one: never the options separately.

### Locales

`locales`: en, fr, es, de, it, ru, ja, ko, zh, ar, nl, sv, da, fi, pl, tr, th. Any other
can be imported from `@faker-js/faker`.

Loading them all takes time, which every test file pays. `@diister/valibot-mock/core` is
the same package without `locales`, and takes a bit more than half the time to import. It
changes nothing to a bundle, where unused locales are left out anyway. To load another
language alone:

```ts
import * as v from "valibot";
import { faker as french } from "@faker-js/faker/locale/fr";
import { createMockGenerator } from "@diister/valibot-mock/core";

createMockGenerator(v.object({ city: v.string() }), {
  faker: { locale: french.rawDefinitions }
});
```

## 🚨 Failures

Generation never falls back to invalid data. It throws a `MockGenerationError` with the
`path` and the `schemaType` of the node, the `pattern` of a regex-backed string, and as
its `cause` the error of your own code, if any. This happens when:

- a `fake()` throws or never returns a valid value, or `resolve` returns an invalid one;
- a `custom`, a `check` or an `instance` expects what cannot be guessed;
- a pattern cannot fit `maxLength`, or contradicts itself, as `/^(?!a)a$/` does.

Give the field that the message names a `fake()`, or answer it from `resolve`.

## 🚧 Limits

- Only the fields that a check reads can be observed. Sums, counts, percentages,
  durations and references between them are tried; a check that asks for anything
  else, such as a postal code that depends on the country, is met by chance alone.
- A recursive schema must recurse through `v.lazy`. Through object getters it is not
  bounded, and may fail with a `MockGenerationError`.
- A regex prone to catastrophic backtracking can be slow here, as in Valibot itself.
- A transform that modifies a class instance in place may be applied to it twice (a
  `Date` is safe).
- `function` and `promise` yield stubs, which return or resolve to `undefined`.
- Async schemas (`objectAsync`, `pipeAsync`…) throw a `MockGenerationError`.

## ⬆️ Upgrading from 0.1.x

- A given seed yields different values.
- An absent optional field has no key, instead of a key set to `undefined`.
- Far more names are recognised, on numbers and dates too. Other texts are neutral words
  instead of random characters, and other numbers are not negative and have few decimals.
- `fake()` and `resolve` return an **input** of the schema. A transform that keeps the
  type, such as `(text) => text + "!"`, was applied twice to their values, and is now
  applied once.
- A `fake()` that throws or is never valid, and an unsupported schema, throw instead of
  being replaced by random data.
- Overrides on a schema that does not produce a plain object throw, instead of being
  ignored.
- Every generation failure is a `MockGenerationError`. Invalid options throw a
  `RangeError` or a `TypeError`.
- A check that links fields is called with values adjusted to meet it.
- The `VOID` type is no longer exported. `locales.pt`, which the README listed, never
  existed: import `pt_BR` or `pt_PT` from `@faker-js/faker`.
- `randexp` is no longer a dependency.

## 📄 License

MIT. The API may evolve before version 1.0.
