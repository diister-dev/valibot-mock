/**
 * Schemas shared by the benchmark (`bench.ts`) and the output fingerprint
 * (`fingerprint.ts`). Erasable TypeScript only: node runs it unbuilt.
 */
import * as v from "valibot";

type Fake = (generator: (faker: any, context: any) => unknown) => any;

export interface BenchCase {
  name: string;
  /** Builds a FRESH schema (new objects each call: nothing cached on it). */
  schema: () => v.GenericSchema<any>;
  options?: Record<string, unknown>;
  /** Values generated per sample; fixed so every run does the same work. */
  n: number;
}

const Role = { Admin: "admin", Editor: "editor", Viewer: "viewer" } as const;

const flat = () =>
  v.object({
    alpha: v.string(),
    beta: v.string(),
    gamma: v.string(),
    delta: v.string(),
    count: v.number(),
    ratio: v.number(),
    total: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(500)),
    active: v.boolean(),
  });

const address = () =>
  v.object({
    street: v.string(),
    city: v.string(),
    zipCode: v.string(),
    country: v.string(),
  });

const user = () =>
  v.object({
    id: v.pipe(v.string(), v.uuid()),
    email: v.pipe(v.string(), v.email(), v.maxLength(254)),
    firstName: v.pipe(v.string(), v.minLength(1), v.maxLength(80)),
    lastName: v.pipe(v.string(), v.minLength(1), v.maxLength(80)),
    username: v.string(),
    age: v.pipe(v.number(), v.integer(), v.minValue(18), v.maxValue(99)),
    role: v.enum(Role),
    status: v.picklist(["active", "pending", "disabled"]),
    website: v.optional(v.pipe(v.string(), v.url())),
    phone: v.nullable(v.string()),
    bio: v.optional(v.string()),
    address: address(),
    tags: v.pipe(v.array(v.string()), v.maxLength(5)),
    createdAt: v.date(),
    updatedAt: v.pipe(v.string(), v.isoTimestamp()),
    lastLogin: v.nullish(v.date()),
  });

const nest = (depth: number): v.GenericSchema<any> =>
  depth === 0
    ? v.object({ x: v.number(), label: v.string() })
    : v.object({
        level: v.literal(depth),
        name: v.string(),
        meta: v.object({ a: v.number(), b: v.boolean() }),
        children: v.pipe(
          v.array(nest(depth - 1)),
          v.minLength(2),
          v.maxLength(2),
        ),
      });

const wide = () => {
  const entries: Record<string, v.GenericSchema<any>> = {};
  for (let i = 0; i < 60; i++) {
    entries[`field${i}`] = [
      () => v.string(),
      () => v.number(),
      () => v.boolean(),
      () => v.optional(v.string()),
      () => v.pipe(v.string(), v.minLength(3), v.maxLength(12)),
      () => v.picklist(["a", "b", "c"]),
    ][i % 6]!();
  }
  return v.object(entries);
};

const variants = () => {
  const shape = v.variant("kind", [
    v.object({ kind: v.literal("circle"), radius: v.number() }),
    v.object({ kind: v.literal("rect"), w: v.number(), h: v.number() }),
    v.object({ kind: v.literal("text"), content: v.string() }),
    v.object({ kind: v.literal("group"), ids: v.array(v.number()) }),
  ]);
  const scalar = v.union([v.string(), v.number(), v.boolean(), v.null()]);
  const event = v.union([
    v.object({ type: v.literal("created"), shape }),
    v.object({ type: v.literal("moved"), dx: v.number(), dy: v.number() }),
    v.object({ type: v.literal("props"), values: v.array(scalar) }),
  ]);
  return v.object({
    shape,
    value: scalar,
    events: v.pipe(v.array(event), v.minLength(4), v.maxLength(4)),
  });
};

const tree = (): v.GenericSchema<any> => {
  const node: v.GenericSchema<any> = v.lazy(() =>
    v.object({
      label: v.string(),
      weight: v.number(),
      children: v.optional(v.array(node)),
    }),
  );
  return v.object({ root: node });
};

const regexes = () =>
  v.object({
    ref: v.pipe(v.string(), v.regex(/^user:[a-zA-Z0-9]{20}$/)),
    ulid: v.pipe(v.string(), v.ulid()),
    color: v.pipe(v.string(), v.hexColor()),
    day: v.pipe(v.string(), v.isoDate()),
    slug: v.pipe(v.string(), v.slug(), v.maxLength(40)),
    sku: v.pipe(v.string(), v.regex(/^[A-Z]{3}-\d{4}(-[a-z]+)?$/)),
  });

const bigArray = () =>
  v.pipe(
    v.array(v.object({ id: v.number(), label: v.string(), on: v.boolean() })),
    v.minLength(5000),
    v.maxLength(5000),
  );

const transforming = () =>
  v.object({
    defaulted: v.nullable(v.number(), 7),
    trimmed: v.pipe(v.string(), v.trim(), v.toUpperCase()),
    suffixed: v.pipe(
      v.string(),
      v.transform((s) => `${s}!`),
    ),
    flag: v.optional(v.boolean(), true),
    nested: v.object({
      deep: v.object({
        code: v.pipe(
          v.string(),
          v.transform((s) => s.slice(0, 5)),
        ),
        items: v.pipe(
          v.array(v.pipe(v.string(), v.trim())),
          v.minLength(5),
          v.maxLength(5),
        ),
      }),
    }),
  });

const metadata = (fake: Fake) => () => {
  const base = v.pipe(v.string(), v.minLength(2), v.title("Name"));
  const named = v.pipe(base, v.maxLength(30), v.description("A name"));
  const branded = v.pipe(named, v.brand("Name"), v.metadata({ ui: "text" }));
  const amount = v.pipe(
    v.pipe(v.number(), v.minValue(0)),
    v.maxValue(100),
    v.title("Amount"),
  );
  const line = v.pipe(
    v.object({ name: branded, amount, note: v.pipe(base, v.readonly()) }),
    v.title("Line"),
    v.brand("Line"),
  );
  return v.pipe(
    v.object({
      owner: branded,
      nick: v.pipe(
        v.string(),
        v.title("Nick"),
        fake((f) => f.helpers.arrayElement(["bob", "eve", "zoe"])),
      ),
      lines: v.pipe(v.array(line), v.minLength(5), v.maxLength(5)),
    }),
    v.title("Invoice"),
    v.metadata({ table: "invoices" }),
  );
};

export function benchCases(fake: Fake): BenchCase[] {
  return [
    { name: "flat object", schema: flat, n: 1500 },
    { name: "realistic user", schema: user, n: 250 },
    { name: "deep nesting", schema: () => nest(5), n: 40 },
    { name: "wide object (60)", schema: wide, n: 200 },
    { name: "variant/union", schema: variants, n: 400 },
    {
      name: "lazy tree",
      schema: tree,
      options: { defaultArrayMaxLength: 3 },
      n: 600,
    },
    { name: "regex-heavy", schema: regexes, n: 250 },
    {
      name: "array x5000",
      schema: bigArray,
      options: { defaultArrayMaxLength: 5000 },
      n: 1,
    },
    { name: "transforming", schema: transforming, n: 700 },
    { name: "metadata/pipes", schema: metadata(fake), n: 300 },
  ];
}
