/** Which schemas have no value in common, as their types tell. */
import {
  type AnySchema,
  COLLECTIONS,
  domainOf,
  entryNames,
  factsOf,
  isOmittable,
  layoutOf,
  OBJECTS,
  PLAIN,
  TUPLES,
} from "./schema.ts";
import { accepts } from "./validate.ts";

/**
 * Whether no value satisfies both schemas, as far as their types tell: a pipe
 * may still refuse what they have in common.
 */
export function excludes(one: AnySchema, other: AnySchema): boolean {
  const known = (factsOf(one).excludes ??= new WeakMap());
  let answer = known.get(other);
  if (answer === undefined) {
    answer = compare(one, other);
    known.set(other, answer);
  }
  return answer;
}

function compare(one: AnySchema, other: AnySchema): boolean {
  // A fallback accepts anything.
  if (one.fallback !== undefined || other.fallback !== undefined) return false;
  const { head } = layoutOf(one);
  const { head: against } = layoutOf(other);
  if (OBJECTS.has(head.type) && OBJECTS.has(against.type)) {
    const shared = new Set(entryNames(against));
    return entryNames(head).some((name) => {
      if (!shared.has(name)) return false;
      const mine = head.entries[name];
      const its = against.entries[name];
      return !isOmittable(mine) && !isOmittable(its) && excludes(mine, its);
    });
  }
  if (PLAIN.has(head.type)) {
    if (PLAIN.has(against.type)) return head.type !== against.type;
    // An object schema without any required key accepts a date.
    if (isStructure(against)) {
      return (
        head.type !== "date" ||
        !OBJECTS.has(against.type) ||
        !entryNames(against).every((name) => isOmittable(against.entries[name]))
      );
    }
  } else if (PLAIN.has(against.type)) return excludes(other, one);
  return (
    refusesAll(head, domainOf(against)) || refusesAll(against, domainOf(head))
  );
}

function isStructure({ type }: AnySchema): boolean {
  return OBJECTS.has(type) || TUPLES.has(type) || COLLECTIONS.has(type);
}

/** Only answers for types that tell it without reading what they hold. */
function refusesAll(
  head: AnySchema,
  values: readonly unknown[] | null,
): boolean {
  if (values === null) return false;
  const tells =
    PLAIN.has(head.type) || isStructure(head) || domainOf(head) !== null;
  return tells && !values.some((value) => accepts(head, value));
}

/** Whether every value suits one of the options at most. */
export function areDisjoint(options: readonly AnySchema[]): boolean {
  return options.every((option, index) =>
    options.slice(0, index).every((earlier) => excludes(earlier, option)),
  );
}
