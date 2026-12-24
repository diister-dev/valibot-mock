/** Parses values, and keeps what the parse says about them. */
import * as v from "valibot";
import type { AnySchema } from "./schema.ts";
import type { State } from "./state.ts";

/**
 * Whether the schema accepts a value. The output, or the refusal, is left in
 * the state.
 */
export type Check = (state: State, value: unknown) => boolean;

/** Why a value was refused: valibot's issues, or what the parse threw. */
export type Refusal =
  | { issues: readonly v.BaseIssue<unknown>[] }
  | { error: unknown }
  | null;

export function createCheck(schema: AnySchema): Check {
  return schema.fallback === undefined
    ? (state, value) => check(schema, state, value)
    : checkBehindFallback(schema);
}

function check(schema: AnySchema, state: State, value: unknown): boolean {
  let parsed: v.SafeParseResult<v.GenericSchema>;
  try {
    parsed = v.safeParse(schema, value);
  } catch (error) {
    // Code of the user's, in a check or a transformation. Another value may
    // suit it better.
    state.refusal = { error };
    return false;
  }
  if (!parsed.success) {
    state.refusal = { issues: parsed.issues };
    return false;
  }
  state.parsedBy = schema;
  state.parsedInput = value;
  state.parsedOutput = parsed.output;
  return true;
}

/**
 * A schema with a fallback accepts anything, by returning the fallback. The
 * parse is run with one that tells when it is used.
 */
function checkBehindFallback(schema: AnySchema): Check {
  let issues: v.BaseIssue<unknown>[] | undefined;
  const probe = Object.create(schema, {
    fallback: {
      value: (dataset: { issues: v.BaseIssue<unknown>[] }) => {
        issues = dataset.issues;
      },
    },
  });
  return (state, value) => {
    issues = undefined;
    if (!check(probe, state, value)) return false;
    if (issues === undefined) return true;
    state.refusal = { issues };
    return false;
  };
}

/** The first reason of a refusal, truncated: a message may quote the value. */
export function reasonOf(refusal: Refusal): string {
  if (refusal === null) return "";
  if ("error" in refusal) return messageOf(refusal.error);
  const issue = refusal.issues[0]!;
  const where = v.getDotPath(issue);
  const text = `${where ? `${where}: ` : ""}${issue.message}`;
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** Every reason of a refusal. */
export function reasonsOf(refusal: Refusal): string {
  return refusal !== null && "issues" in refusal
    ? refusal.issues.map((issue) => issue.message).join("; ")
    : reasonOf(refusal);
}

export function causeOf(refusal: Refusal): unknown {
  return refusal !== null && "error" in refusal ? refusal.error : undefined;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
