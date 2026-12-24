/**
 * Whether parsing a generated value returns that value. A document made of
 * such nodes needs no parse to know its output.
 *
 * Every rule is conservative: what is not known to be an identity is parsed.
 */
import {
  type AnySchema,
  domainOf,
  entryNames,
  type Facts,
  factsOf,
  isAltering,
  isBare,
  isOmittable,
  isScalar,
  isSchema,
  layoutOf,
  NARROWING,
  OBJECTS,
  safeTarget,
  TUPLES,
  WIDENING,
} from "./schema.ts";

/** Schemas judged during the current top-level judgement. */
let assumed: Facts[] | null = null;

/** Schemas being judged, one inside the other. */
let nesting = 0;

/**
 * Nesting past which the answer is taken to be no: a getter that builds a new
 * schema on every call has no end.
 */
const MAX_NESTING = 200;

/**
 * Whether the parse of any value generated for `schema` returns an equal
 * value. A recursive schema is assumed to be one while it is being judged:
 * every rule is a conjunction, so the answer is the greatest fixpoint.
 */
export function isIdentity(schema: AnySchema): boolean {
  if (typeof schema !== "object" || schema === null) return false;
  if (!schema.pipe && isScalar(schema)) return schema.fallback === undefined;
  const facts = factsOf(schema);
  if (facts.identity !== undefined) return facts.identity;
  if (assumed !== null) return judgeNested(schema, facts, assumed);

  assumed = [];
  try {
    const identity = judgeNested(schema, facts, assumed);
    // Those judged true may have been so on the assumption that a schema now
    // judged false was: they are judged again on their own when asked.
    if (!identity) {
      for (const judged of assumed) {
        if (judged.identity) judged.identity = undefined;
      }
    }
    return identity;
  } finally {
    assumed = null;
  }
}

function judgeNested(
  schema: AnySchema,
  facts: Facts,
  judged: Facts[],
): boolean {
  if (nesting >= MAX_NESTING) return false;
  nesting++;
  judged.push(facts);
  facts.identity = true;
  let identity = false;
  try {
    identity = judge(schema);
  } finally {
    nesting--;
    facts.identity = identity;
  }
  return identity;
}

function judge(schema: AnySchema): boolean {
  // The fallback of an entry fills in for the key left out.
  if (schema.fallback !== undefined) return false;
  const { head, items } = layoutOf(schema);
  if (items.some(isAltering)) return false;
  // Schemas further down the pipe see the same value.
  if (!items.every((item) => !isSchema(item) || isIdentity(item))) return false;
  if (isScalar(head)) return true;
  const { type } = head;
  if (OBJECTS.has(type)) return objectIsIdentity(head);
  if (TUPLES.has(type)) {
    return (
      head.items.every(isIdentity) &&
      (type !== "tuple_with_rest" || isIdentity(head.rest))
    );
  }
  if (WIDENING.has(type)) {
    return head.default === undefined && isIdentity(head.wrapped);
  }
  if (NARROWING.has(type)) return isIdentity(head.wrapped);
  switch (type) {
    case "array":
      return isIdentity(head.item);
    case "set":
      return isIdentity(head.value);
    case "map":
    case "record":
      return isIdentity(head.key) && isIdentity(head.value);
    case "union":
    case "variant":
      return choiceIsIdentity(head);
    case "lazy": {
      const target = safeTarget(head);
      return target !== undefined && isIdentity(target);
    }
    default:
      // An intersect merges what its options return.
      return false;
  }
}

function objectIsIdentity(head: AnySchema): boolean {
  return (
    entryNames(head).every(
      // Assigning this key sets the prototype of the output instead.
      (name) => name !== "__proto__" && isIdentity(head.entries[name]),
    ) &&
    (head.type !== "object_with_rest" || isIdentity(head.rest))
  );
}

/**
 * A choice returns what its FIRST accepting option returns, which may be
 * another one than the value was drawn from, and an object option strips the
 * keys it does not know.
 */
function choiceIsIdentity(head: AnySchema): boolean {
  const options = optionsOf(head);
  return (
    options.every(isIdentity) &&
    options.every((option, index) =>
      options
        .slice(0, index)
        .every((earlier) => leavesAlone(earlier, option, discriminators(head))),
    )
  );
}

/** The options of a choice, those of nested choices included. */
function optionsOf(schema: AnySchema): AnySchema[] {
  return (schema.options as AnySchema[]).flatMap((option) =>
    (option.type === "union" || option.type === "variant") && !option.pipe
      ? optionsOf(option)
      : [option],
  );
}

function discriminators(schema: AnySchema): string[] {
  return schema.type === "variant" ? [schema.key] : [];
}

/** Whether `earlier` refuses the values of `option`, or returns them as is. */
function leavesAlone(
  earlier: AnySchema,
  option: AnySchema,
  keys: string[],
): boolean {
  const first = unwrapped(earlier);
  const second = unwrapped(option);
  if (first === null || second === null) return false;
  const kind = kindOf(first);
  if (kind === "scalar") return true;
  if (kind === "array") {
    return kindOf(second) !== "array" || isScalar(layoutOf(first).head.item);
  }
  if (kind !== "object") return false;
  if (kindOf(second) === "object") return areDisjoint(first, second, keys);
  // An object schema accepts any array or instance that has its keys.
  return (
    kindOf(second) === "scalar" &&
    !HOLDS_OBJECTS.has(layoutOf(second).head.type)
  );
}

/** Scalar schemas whose values may be objects. */
const HOLDS_OBJECTS = new Set([
  "any",
  "unknown",
  "date",
  "file",
  "blob",
  "instance",
  "custom",
  "promise",
  "function",
]);

function kindOf(schema: AnySchema): "scalar" | "object" | "array" | "other" {
  const { head } = layoutOf(schema);
  if (isScalar(head)) return "scalar";
  if (OBJECTS.has(head.type)) return "object";
  return head.type === "array" ? "array" : "other";
}

/** The schema behind wrappers and lazy ones; their empty cases are scalars. */
function unwrapped(schema: AnySchema): AnySchema | null {
  let current = schema;
  for (let i = 0; i < 16; i++) {
    const { head } = layoutOf(current);
    if (WIDENING.has(head.type) || NARROWING.has(head.type)) {
      current = head.wrapped;
    } else if (head.type === "lazy") current = safeTarget(head);
    else return current;
    if (typeof current !== "object" || current === null) return null;
  }
  return null;
}

/**
 * Whether two object schemas demand values of one key that never meet: no
 * value satisfies both. `keys` restricts the search to those keys.
 */
export function areDisjoint(
  first: AnySchema,
  second: AnySchema,
  keys: string[] = [],
): boolean {
  const { entries } = layoutOf(first).head;
  const others = layoutOf(second).head.entries;
  if (!entries || !others) return false;
  return (keys.length > 0 ? keys : Object.keys(entries)).some((key) => {
    const allowed = entries[key] && markersOf(entries[key]);
    const drawn = others[key] && markersOf(others[key]);
    return (
      allowed && drawn && !drawn.some((one: unknown) => allowed.includes(one))
    );
  });
}

/** The values an entry lists, when it has to hold one of them. */
function markersOf(entry: AnySchema): readonly unknown[] | null {
  return isOmittable(entry) || !isBare(entry) ? null : domainOf(entry);
}
