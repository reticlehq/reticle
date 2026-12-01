/** Max issues rendered — a union rejection can emit one per member, which is how the array became unreadable. */
const MAX_RENDERED_ISSUES = 3;

/** The fields a zod issue always carries. Anything without both is not an issue array. */
interface ZodIssueShape {
  code: string;
  message: string;
  path?: unknown[];
  keys?: unknown[];
}

function isZodIssue(value: unknown): value is ZodIssueShape {
  if (typeof value !== 'object' || null === value) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return 'string' === typeof v['code'] && 'string' === typeof v['message'];
}

/** `["net","urlContains"]` → `net.urlContains`; an empty path means the object itself. */
function issueClause(issue: ZodIssueShape): string {
  if ('unrecognized_keys' === issue.code && Array.isArray(issue.keys)) {
    return `unknown field ${issue.keys.map(String).join(', ')}`;
  }
  const path = issue.path ?? [];
  return `${0 === path.length ? 'the arguments' : path.map(String).join('.')}: ${issue.message}`;
}

/**
 * A serialized zod issue array, rendered as a sentence. Anything else is returned untouched.
 *
 * This is the one boundary every agent-visible tool failure crosses, which is why the rewrite lives
 * here rather than in each tool. `parsePredicate` solved this for the three predicate tools by never
 * producing the array; it cannot help anywhere else, because the MCP SDK validates a tool's schema
 * BEFORE our handler runs. So `reticle_session` with no action — the commonest mistake there is —
 * never reaches the friendly "unknown action … expected: [tune, yield, …]" its handler already
 * builds, and the agent gets the raw array instead. Driven live against the shipped daemon.
 *
 * Conservative by construction: it only rewrites a JSON ARRAY whose every element carries both
 * `code` and `message`. A tool that legitimately returns JSON is left alone.
 */
export function zodArrayAsSentence(message: string): string {
  const text = message.trim();
  if (!text.startsWith('[')) {
    return message;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return message; // not JSON at all — e.g. prose that happens to open with a bracket
  }
  if (!Array.isArray(parsed) || 0 === parsed.length || !parsed.every(isZodIssue)) {
    return message;
  }
  const shown = parsed.slice(0, MAX_RENDERED_ISSUES).map(issueClause).join('; ');
  const rest = parsed.length - MAX_RENDERED_ISSUES;
  return rest > 0 ? `${shown} (and ${String(rest)} more)` : shown;
}
