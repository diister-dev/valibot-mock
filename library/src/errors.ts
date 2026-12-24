/** What a {@link MockGenerationError} knows about the node that failed. */
export interface MockGenerationErrorDetails {
  path: string;
  schemaType: string;
  pattern?: string | undefined;
  /** The error a hook, a schema or faker threw, when there is one. */
  cause?: unknown;
}

/**
 * Thrown when the generator cannot produce a valid value for a schema node.
 *
 * Carries the node's path and, for a regex-backed string, the pattern, so a
 * caller can report WHICH field failed on WHAT without re-running anything.
 * The message never embeds the rejected value itself: a regex-backed draw can
 * be kilobytes long, and would bury the actual cause.
 */
export class MockGenerationError extends Error {
  /** Dot-separated path of the node (`""` at the root). */
  readonly path: string;
  /** Valibot type of the node (`string`, `object`…). */
  readonly schemaType: string;
  /** The pattern of a regex-backed string, as `/source/flags`. */
  readonly pattern: string | undefined;

  constructor(message: string, details: MockGenerationErrorDetails) {
    super(
      message,
      details.cause === undefined ? undefined : { cause: details.cause },
    );
    this.name = "MockGenerationError";
    this.path = details.path;
    this.schemaType = details.schemaType;
    this.pattern = details.pattern;
  }
}

/** The text of anything thrown. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Longest path that a message quotes whole. */
const MAX_SHOWN = 200;

/** A path as messages quote it: endless recursion makes endless ones. */
export function shown(path: string): string {
  const half = MAX_SHOWN / 2;
  return path.length > MAX_SHOWN
    ? `${path.slice(0, half)}…${path.slice(-half)}`
    : path;
}

/** The error of a node that has no value, worded the same everywhere. */
export function cannotGenerate(
  reason: string,
  details: MockGenerationErrorDetails,
): MockGenerationError {
  const { path, schemaType } = details;
  return new MockGenerationError(
    `Cannot generate a value at "${shown(path)}" (schema type "${schemaType}"): ${reason}`,
    details,
  );
}
