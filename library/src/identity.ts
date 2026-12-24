/**
 * Whether parsing a generated value returns that value. A document made of
 * such nodes needs no parse to know its output.
 *
 * Every rule is conservative: a value parsed for nothing costs some time, one
 * that should have been parsed is wrong.
 */
import { areDisjoint } from "./disjoint.ts";
import {
  type AnySchema,
  CHOICES,
  childrenOf,
  factsOf,
  isAltering,
  isScalar,
  isSchema,
  layoutOf,
  OBJECTS,
  type PipeItem,
  safeTarget,
  WIDENING,
} from "./schema.ts";

/** Schemas judged at most: a getter that builds a new one has no end. */
const MAX_JUDGED = 5000;

/**
 * Whether the parse of any value generated for `schema` returns an equal
 * value: it does when every schema below, itself included, changes nothing.
 */
export function isIdentity(schema: AnySchema): boolean {
  if (!isSchema(schema)) return false;
  if (!schema.pipe && isScalar(schema)) return changesNothing(schema);
  return (factsOf(schema).identity ??= judge(schema));
}

function judge(schema: AnySchema): boolean {
  const judged = new Set<AnySchema>([schema]);
  // A set yields what is added to it while it is read.
  for (const current of judged) {
    if (!changesNothing(current)) return false;
    for (const child of childrenOf(current)) {
      // Not worth a place in the set: most schemas are bare scalars.
      if (child.pipe || !isScalar(child)) judged.add(child);
      else if (!changesNothing(child)) return false;
    }
    if (judged.size > MAX_JUDGED) return false;
  }
  return true;
}

/** Whether the schema leaves alone what those it holds return. */
function changesNothing(schema: AnySchema): boolean {
  // The fallback of an entry fills in for the key left out.
  if (schema.fallback !== undefined) return false;
  if (schema.pipe) {
    const [first, ...items] = schema.pipe;
    return items.every(keepsValue) && changesNothing(first);
  }
  const { type } = schema;
  if (isScalar(schema)) return true;
  if (WIDENING.has(type)) return schema.default === undefined;
  if (CHOICES.has(type)) return choiceChangesNothing(schema);
  if (type === "lazy") return safeTarget(schema) !== undefined;
  // Assigning this key sets the prototype of the output instead.
  if (OBJECTS.has(type)) return !Object.hasOwn(schema.entries, "__proto__");
  return HOLDERS.has(type);
}

/**
 * Other schemas that return what those they hold do. An intersect is none: it
 * merges what its options return.
 */
const HOLDERS = new Set([
  "array",
  "map",
  "non_nullable",
  "non_nullish",
  "non_optional",
  "record",
  "set",
  "loose_tuple",
  "strict_tuple",
  "tuple",
  "tuple_with_rest",
]);

/**
 * Whether what follows the head of a pipe returns the value it is given. An
 * object schema there strips the keys it does not know.
 */
function keepsValue(item: PipeItem): boolean {
  if (!isSchema(item)) return !isAltering(item);
  return isScalar(item) && changesNothing(item);
}

/**
 * A choice returns what its FIRST accepting option returns, which may be
 * another one than the value was drawn from, and an object option strips the
 * keys it does not know. That takes two options that accept one same object.
 */
function choiceChangesNothing(schema: AnySchema): boolean {
  const holders = optionsOf(schema).filter((option) => {
    const { head } = layoutOf(option);
    return !isScalar(head) || HOLDS_OBJECTS.has(head.type);
  });
  return areDisjoint(holders);
}

/** The options of a choice, those of nested choices included. */
function optionsOf(schema: AnySchema): AnySchema[] {
  return (schema.options as AnySchema[]).flatMap((option) =>
    CHOICES.has(option.type) && !option.pipe ? optionsOf(option) : [option],
  );
}

/** Scalar schemas whose values may be objects. */
export const HOLDS_OBJECTS = new Set([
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
