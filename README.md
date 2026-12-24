# @diister/valibot-mock

> Mock data generator for Valibot schemas

This package allows you to automatically generate valid test data from [Valibot](https://valibot.dev) schemas using [Faker.js](https://fakerjs.dev) to create realistic values.

## ✨ Features

- 🎯 **Automatic generation**: Creates valid data based on your Valibot schemas
- 🌍 **Multi-language support**: Uses Faker.js with locale support
- 🔧 **Configurable**: Customizable options (seed, attempts, sizes)
- 📦 **Extensive type support**: Wide support for Valibot types (primitives, objects, arrays, unions, etc.)
- 🏷️ **Realistic**: Values follow the names of the fields, and agree with each other
- ⚡ **Performant**: Each schema is analysed once; [a light entry point](#faster-imports) starts fast

## 📋 Supported types

### Primitive types
- `string`, `number`, `boolean`, `date`, `bigint`, `symbol`, `nan`
- Pipe support: `minLength`, `maxLength`, `regex`, `minValue`, `maxValue`, `integer`, `email`, `url`, `uuid`, `ip`, `isoTimestamp`, and the other regex-backed actions (`ulid`, `slug`, `isoDate`, …)
- Any other check is honoured by drawing again until the value passes, then by [adjusting the fields it reads](#checks-that-link-fields)

### Collection types
- `array`, `record`, `map`, `set`
- `object`, `looseObject`, `strictObject`, `objectWithRest`
- `tuple`, `looseTuple`, `strictTuple`, `tupleWithRest`

### Choice types
- `union`, `enum`, `picklist`, `literal`, `variant`

### Modifier types
- `optional`, `exactOptional`, `undefinedable`, `nullable`, `nullish`, `nonNullable`, `nonNullish`, `nonOptional`
- `brand` - for branded/tagged types

### Special types
- `lazy`, `intersect`, `custom`, `unknown`, `any`
- `null`, `undefined`, `void`, `never`
- `file`, `blob`, `instance`, `function`, `promise`

The generator cannot guess what a `custom`, an `instance` or a `check` expects:
when its guess is refused, generation [fails](#failures) and names the field.
Give that field a `fake()`.

## 🚀 Installation

`valibot` is a **peer dependency**: the generator reads and validates the very
schema objects you hand it, so it has to use your copy of valibot rather than
bundle a second one.

```bash
# Bun / npm / pnpm / yarn
bun add @diister/valibot-mock valibot

# Deno
deno add jsr:@diister/valibot-mock npm:valibot
```

```ts
import { createMockGenerator } from "@diister/valibot-mock";
import * as v from "valibot";
```

Published to npm as `@diister/valibot-mock` and to JSR under the same name; the
two carry the same code. Runs on Bun, Deno and Node.js — the Node floor is
`^20.19 || ^22.13 || ^23.5 || >=24`, inherited from `@faker-js/faker`.

## 💡 Usage

### Basic example

```ts
import * as v from "valibot";
import { createMockGenerator } from "@diister/valibot-mock";

const UserSchema = v.object({
  id: v.pipe(v.string(), v.regex(/^user:[A-Z0-9]{16}$/)),
  email: v.pipe(v.string(), v.email()),
  firstName: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(32))),
  lastName: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(32))),
  age: v.pipe(v.number(), v.integer(), v.minValue(18), v.maxValue(120)),
  status: v.picklist(["active", "inactive", "pending"]),
  roles: v.array(v.string()),
  createdAt: v.pipe(v.string(), v.isoTimestamp())
});

const generator = createMockGenerator(UserSchema);

// Generate a single user
const mockUser = generator.generate();
console.log(mockUser);

// Generate multiple users
const mockUsers = generator.generateMany(5);
console.log(mockUsers);
```

### Custom Data Generation with `fake()`

For more realistic data generation, you can use the `fake()` function to provide custom generators:

```typescript
import * as v from "valibot";
import { createMockGenerator, fake } from "@diister/valibot-mock";

const UserSchema = v.object({
  // Use fake() for custom realistic data generation
  firstName: v.pipe(
    v.string(),
    v.minLength(2),
    fake((faker, context) => {
      console.log(`Generating firstName at ${context.path}`);
      return faker.person.firstName();
    })
  ),
  lastName: v.pipe(
    v.string(),
    fake((faker) => faker.person.lastName())
  ),
  email: v.pipe(
    v.string(),
    v.email(),
    fake((faker) => faker.internet.email())
  ),
  // Fields without fake() use intelligent defaults
  age: v.pipe(
    v.number(),
    v.minValue(18),
    v.maxValue(80)
  ),
  bio: v.optional(v.pipe(
    v.string(),
    v.maxLength(500),
    fake((faker) => faker.person.bio())
  ))
});

const mockGenerator = createMockGenerator(UserSchema);
const userData = mockGenerator.generate();

// Output:
// {
//   firstName: "John",
//   lastName: "Doe",
//   email: "john.doe@example.com",
//   age: 25.4,
//   bio: "Software engineer and coffee enthusiast"
// }
```

### Seed, dates and locale

```ts
import * as v from "valibot";
import { createMockGenerator, locales } from "@diister/valibot-mock";

const PersonSchema = v.object({ firstName: v.string(), bornOn: v.date() });

const generator = createMockGenerator(PersonSchema, {
  faker: {
    locale: locales.fr,
    seed: 42,
    refDate: "2026-01-01T00:00:00.000Z"
  }
});
```

With a given version of the library, the same seed yields the same values on
every runtime. Generated dates are relative to `refDate`; without it, a seeded
generator uses a fixed date (2025-01-01) so that its output does not drift from
one day to the next, and an unseeded one uses the current time.

Several locales can be given in order of preference. What they lack is taken
from English.

### Overriding fields

`generate()` and `generateMany()` accept values for the top-level fields of an
object:

```ts
import * as v from "valibot";
import { createMockGenerator } from "@diister/valibot-mock";

const PostSchema = v.object({ id: v.number(), authorId: v.string() });
const posts = createMockGenerator(PostSchema);

posts.generate({ authorId: "user-1" });
posts.generateMany(3, { authorId: "user-1" });         // same value in every item
posts.generateMany(3, (index) => ({ id: index + 1 })); // one value per item
```

Overrides replace fields of the finished output and are **not validated**. They
only apply to schemas that produce a plain object. To have a value validated,
taken into account by the fields around it, or to reach a nested field, use
[`resolve`](#the-resolve-hook).

## 📖 API

### `createMockGenerator<T>(schema, options?)`

Creates a mock generator for a given schema.

#### Parameters

- `schema`: The Valibot schema to use
- `options?`: Configuration options

#### Options

```ts
interface MockGeneratorOptions {
  faker?: {
    locale?: LocaleDefinition | LocaleDefinition[]; // use the exported locales
    seed?: number;                  // Seed for reproducible results
    refDate?: Date | string | number; // "Now" for generated dates
    randomizer?: Randomizer;
  };
  maxAttempts?: number;             // Max attempts per value (default: 100)
  maxRegexAttempts?: number;        // Max draws for a regex-backed string (default: 50)
  defaultArrayMaxLength?: number;   // Max array size (default: 10; 5 for sets, maps and records)
  defaultStringMaxLength?: number;  // Max random string size (default: 20)
  optionalProbability?: number;     // How often optional fields are there, 0 to 1
                                    // (default: 0.5, 1/3 for `nullish`)

  // Realistic values for recognised field names — see "Semantic field names".
  // `false` disables the tier; a record extends or overrides the built-in table.
  semantics?:
    | false
    | Readonly<Record<string, SemanticGenerator<SemanticValue> | undefined>>;

  // Caller-side hook consulted at every node — see "The resolve hook".
  resolve?: (node: ResolveNode) => unknown;
}
```

A larger minimum written in the schema wins over the two `default…MaxLength`
options; a larger maximum does not make values longer. When
`defaultArrayMaxLength` is given, it applies to sets, maps and records too.

`optionalProbability: 1` gives full values, for a fixture or a preview, and `0`
minimal ones. Checks and recursive schemas come first.

A numeric option that is `NaN` or infinite, a negative size, a probability out of
range or an invalid `refDate` throws a `RangeError`; a `locale` given by its name
instead of its definition throws a `TypeError`. Fewer than 1 attempt means 1.

#### Returns

A `MockGenerator` object with methods:
- `generate(overrides?)`: Generate a single value
- `generateMany(count, overrides?)`: Generate multiple values

Generation consults three tiers, in this order: `resolve`, then `fake()`
attached to the schema, then `semantics`.

An optional field that is absent has no key at all. Recursive schemas (`lazy`)
are bounded: past a small depth, generation prefers empty collections, absent
values and non-recursive options.

#### Transforms

`fake()` and `resolve` return what the schema takes as **input**, and its
transforms are then applied. A transform never receives a value it already
transformed, but it may be called more than once for one generated value: keep it
free of side effects.

```ts
import * as v from "valibot";
import { createMockGenerator, fake } from "@diister/valibot-mock";

const LineSchema = v.object({
  price: v.pipe(
    v.string(),
    v.decimal(),
    fake((faker) => faker.commerce.price()), // "12.50"
    v.transform(Number)
  )
});

createMockGenerator(LineSchema).generate(); // { price: 12.5 }
```

#### Checks that link fields

A `check`, `partialCheck` or `rawCheck` that links several fields of an object
or items of an array is met, when it can be, by adjusting the fields it reads:
a confirmation equal to its password, a start before its end, one field at
least out of several, a total equal to the sum of its lines, unique ids. What
`fake()` and `resolve` supply is left as it is: only the other fields are
adjusted. A check may therefore be called more often than there are attempts.

This works on any schema, whatever its fields are called. Where names are
recognised, many of these checks pass at once: see
[Semantic field names](#semantic-field-names).

#### Failures

When no valid value can be produced, `generate()` throws a
`MockGenerationError` (exported) carrying the node's `path`, its
`schemaType` and, for a regex-backed string, its `pattern`. Nothing is
printed to the console.

That includes a `fake()` that throws (the original error is the `cause`) or
never returns a valid value, an invalid value from `resolve`, and a schema type
the generator does not know. None of them falls back to random data.

A regex-backed string is drawn from the pattern with its quantifiers bounded
so that the result fits `maxLength`. Most lookarounds and backreferences are
honoured. Generation fails at once, instead of retrying the whole value, when the
pattern cannot fit `maxLength` or when `maxRegexAttempts` draws all miss it, as
with the contradictory `/^(?!a)a$/`.
Give such a field a `fake()` or answer it from `resolve`.

#### Limits

- A check is a function, of which only the fields it reads can be observed. One
  that asks for a value nothing suggests (a rate applied to an amount, a postal
  code that depends on the country) is only met by chance: give one of the
  fields a `fake()`, or the whole object if they depend on each other.
- A recursive schema must recurse through `v.lazy`. Recursion through object
  getters is not bounded, and may overflow the stack.
- A transform that modifies a class instance in place, rather than returning a
  new one, may be applied to it twice (a `Date` is safe).
- `function` and `promise` yield stubs: a function that returns `undefined`, a
  promise that resolves to `undefined`.
- Async schemas (`objectAsync`, `pipeAsync`, …) are not supported and throw a
  `MockGenerationError`.

### The `resolve` hook

`resolve` is called for every node at any depth, and outranks both `fake()` and
semantics. Return `SKIP` to decline a node and let normal generation continue;
anything else is taken as the value, validated like a generated one, and its
subtree is not visited.

```ts
import * as v from "valibot";
import { createMockGenerator, SKIP } from "@diister/valibot-mock";

const OrderSchema = v.object({
  customer: v.object({ id: v.string(), email: v.pipe(v.string(), v.email()) }),
  items: v.array(v.object({ sku: v.string() }))
});

const generator = createMockGenerator(OrderSchema, {
  resolve: (node) => (node.path === "customer.id" ? "cus_fixed" : SKIP)
});
```

`node.path` is dot-separated from the root (`""` at the root):

| Node | Path |
| --- | --- |
| Object field | `customer.id` |
| Array or tuple item | `items.0.sku` |
| Record value | `prices.<key>` |
| Map or set item | `tags.0` |
| Record or map key | the path of the record or map |

For an `intersect`, the hook is offered the intersect itself, then the single
schema its options combine into, then the fields of that one. It never sees the
options separately.

### Semantic field names

Values follow the name of their field when it is recognised, in English or in
French: `firstName` yields a name, `price` an amount with two decimals,
`expiresAt` a date to come. This applies to strings, numbers, bigints, dates and
ISO date strings, and never against the schema: a value its validations refuse
is not used.

- Keys are normalised: `first_name`, `First-Name` and `firstName` all match
  `firstname`.
- Most keys are recognised at the end of a longer name: `customerEmail`,
  `billing_city`, `unitPrice`. `emailVerified` and `cityCount` are not an email
  address and a city.
- A `name` takes its meaning from what is around it: `company.name`,
  `product.name`, a `name` next to an `email`. Otherwise it is made of neutral
  words.
- Items of an array, record, map or set use the name of the field that holds
  them.

Fields of the same object agree with each other: `fullName`, `email` and
`username` are made from `firstName` and `lastName`, `slug` from `title`,
`updatedAt` follows `createdAt`, `endDate` follows `startDate`, `maxPrice` is not
below `minPrice`, and `total` is `quantity × unitPrice`. `fake()`, `resolve` and
validations still win, field by field, and a check that refuses what a name
suggests gets other values.

```ts
import * as v from "valibot";
import {
  createMockGenerator,
  DEFAULT_SEMANTICS,
  normalizeSemanticKey
} from "@diister/valibot-mock";

normalizeSemanticKey("First-Name"); // "firstname"
Object.keys(DEFAULT_SEMANTICS);     // the built-in keys for strings

const LineSchema = v.object({ sku: v.string(), price: v.number(), email: v.string() });

// Extend or override it; `semantics: false` switches all of this section off.
createMockGenerator(LineSchema, {
  semantics: {
    sku: (faker) => faker.string.alphanumeric(8).toUpperCase(),
    price: (faker) => faker.number.int({ min: 1, max: 9 }) * 100,
    email: undefined // no longer recognised
  }
});
```

A generator of yours is used on fields of the type it returns: a string, a
number, a bigint, a boolean or a `Date`. Given for a built-in key, it replaces it
wherever that key is recognised, so `email` also serves `customerEmail`. Any
other key matches whole names only: `badge` does not serve `customerBadge`.

### `fake(generatorFn)`

Creates custom data generators for more realistic mock data.

#### Parameters

- `generatorFn`: Function `(faker, context) => any`
  - `faker`: Full Faker.js instance
  - `context`: Object with `path` property for current field location

#### Example

```typescript
fake((faker, context) => {
  // context: { path: string } - current field path
  console.log(context.path);
  return faker.string.uuid();
});
```

### Exported locales

```ts
import { locales } from "@diister/valibot-mock";

locales.en; // English
locales.fr; // French
locales.es; // Spanish
locales.de; // German
locales.it; // Italian
locales.ru; // Russian
locales.ja; // Japanese
locales.ko; // Korean
locales.zh; // Chinese (Simplified)
locales.ar; // Arabic
locales.nl; // Dutch
locales.sv; // Swedish
locales.da; // Danish
locales.fi; // Finnish
locales.pl; // Polish
locales.tr; // Turkish
locales.th; // Thai
```

Any other locale can be imported from `@faker-js/faker`. Loading these takes about
half of the time the package needs to start: see below to do without.

### Faster imports

`@diister/valibot-mock/core` is the same package without `locales`. It does not
load their 17 languages, only English, so test files that do not need them start
faster:

```ts
import { createMockGenerator } from "@diister/valibot-mock/core";
```

With another language, load that one alone:

```ts
import * as v from "valibot";
import { faker as french } from "@faker-js/faker/locale/fr";
import { createMockGenerator } from "@diister/valibot-mock/core";

createMockGenerator(v.object({ city: v.string() }), {
  faker: { locale: french.rawDefinitions }
});
```

## ⬆️ Upgrading from 0.1.x

- A given seed yields different values than before.
- An absent optional field has no key, instead of a key set to `undefined`.
- Far more field names are recognised, on numbers and dates too. A number whose
  name says nothing has as few decimals as its range allows, two at least.
- `fake()` and `resolve` return an **input** of the schema: return what comes
  before the transforms, not after.
- A `fake()` that throws or is never valid, and an unsupported schema type, throw
  instead of being replaced by random data.
- Overrides given to a schema that does not produce a plain object throw, instead
  of being ignored.
- A check that links several fields is called with values adjusted to meet it.
- Every generation failure is a `MockGenerationError`.
- The `VOID` type is no longer exported.

## 🔧 Development

This package is under active development. The API may evolve before version 1.0.

## 📄 License

MIT
