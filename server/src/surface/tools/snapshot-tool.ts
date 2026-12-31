// reticle_snapshot (`reticle_look { action: "page" }`): the semantic tree of what is on screen.
import { z } from 'zod';
import {
  ReticleCommand,
  ReticleTool,
  SnapshotMode,
  asNumber,
  asRecord,
  asString,
} from '@reticlehq/core';
import { withSizeCost } from '@/portal/session/output-budget.js';
import { applySnapshotDelta, SnapshotCache } from './read/snapshot-delta.js';
import { noteUnmountedRoot } from './read/snapshot-unmounted-note.js';
import { type ToolDef, commandOrThrow, sessionIdShape } from './tool-kit.js';

/** The most a caller may ask for: the browser's own cap. `limit` only ever makes a read smaller. */
const SNAPSHOT_LIMIT_MAX = 400;

/**
 * A page SDK from before `limit` ignores the cap and sends its whole tree. Said, so the answer is
 * never read as capped when it is not (rule 11: a transform that can change what an agent reads
 * says so).
 */
function overLimit(result: unknown, limit: number | undefined): unknown {
  const r = asRecord(result);
  const nodes = asNumber(r?.['nodes']);
  if (r === undefined || limit === undefined || nodes === undefined || nodes <= limit) {
    return result;
  }
  const said = `This page's Reticle SDK does not know \`limit\`: the tree has ${String(nodes)} elements, not ${String(limit)}. Update the SDK, or pass \`scope\` to read less.`;
  const note = asString(r['note']);
  return { ...r, note: note === undefined ? said : `${note} ${said}` };
}

/** FALLBACK for `diff: true`; the real one is per MCP client on `deps.snapshots`, which says why. */
const SNAPSHOT_CACHE = new SnapshotCache();

/**
 * An empty `interactive` tree is a claim, and it is usually the wrong one.
 *
 * `mode:"interactive"` filters on ARIA role, and a large share of production UI carries none. On
 * MarkText — a shipped Electron editor — it returns NOTHING while `mode:"full"` returns 47 nodes,
 * because its whole block picker is `<div>`s with no role, no testid and no pointer cursor. This
 * tool's own description recommends the lean mode, so an agent takes the cheap look, is handed `""`,
 * and reads it as an empty page. It is the one shape of answer this product must never invent.
 *
 * The browser counts what leanness passed over, so the tool can say which of the two it is.
 */
function noteEmptyLeanTree(result: unknown, mode: string): unknown {
  if (SnapshotMode.INTERACTIVE !== mode) {
    return result;
  }
  const row = asRecord(result);
  if (0 !== asNumber(row['nodes'])) {
    return result;
  }
  const skipped = asNumber(row['leanSkipped']) ?? 0;
  if (0 === skipped) {
    return result;
  }
  return {
    ...row,
    note:
      `no element on this page carries an interactive ARIA role, so this mode found nothing — ` +
      `${String(skipped)} element(s) were passed over for leanness and this is NOT an empty page. ` +
      `Take reticle_snapshot { mode: "full" } instead; the controls here are addressed by text or ` +
      `by testid rather than by role.`,
  };
}

/**
 * An empty tree on a page full of elements is the same claim, from the other cause.
 *
 * `noteEmptyLeanTree` covers leanness and returns early for every other mode, so a `full` snapshot
 * that comes back `{ tree: "", nodes: 0 }` says nothing at all — and that is the shape #672 was
 * reported as: 44 buttons and 12 textboxes on the page, every one computing hidden, both modes
 * empty. The reporter spent about six tool calls and a large console dump establishing the page was
 * fine and the snapshot was wrong, then drove the flow off `reticle_query` refs, which is a
 * workaround no tool description mentions.
 *
 * So the note names the count, says plainly that this is not an empty page, and hands over the path
 * that does work. It does NOT diagnose why the page is hidden: the walk knows what it skipped and
 * cannot know why, and a note that guessed would be the same kind of overconfident answer as the
 * empty tree it replaces.
 */
function noteHiddenPage(result: unknown, mode: string): unknown {
  if (SnapshotMode.STATUS === mode) {
    return result;
  }
  const row = asRecord(result);
  if (0 !== asNumber(row['nodes'])) {
    return result;
  }
  // A note already there is the more specific one (leanness), and two explanations for one empty
  // tree is worse than the better of them alone.
  if (row['note'] !== undefined) {
    return result;
  }
  const skipped = asNumber(row['hiddenSkipped']) ?? 0;
  if (0 === skipped) {
    return result;
  }
  return {
    ...row,
    note:
      `this is NOT an empty page: ${String(skipped)} subtree(s) were skipped because their root ` +
      `computed hidden (aria-hidden, the hidden attribute, or display:none), which is what left the ` +
      `tree empty. If the page is plainly rendered, the visibility computation is the thing that is ` +
      `wrong rather than the app — drive it by reticle_query refs, which do not depend on this walk.`,
  };
}

export const SNAPSHOT_TOOL: ToolDef = {
  name: ReticleTool.SNAPSHOT,
  example: { diff: true },
  description:
    'Semantic accessibility snapshot of the page or a subtree — `mode:"interactive"` returns only the controls, ~3x smaller. Refs (`e42`) are stable: the same element keeps its ref across snapshots and only stops resolving once it leaves the DOM — re-snapshot after a navigation or if a ref fails to resolve, not between ordinary actions. mode: full|interactive|status. Use to see what is on screen right now. The result carries cost:{ bytes, tokens } (estimated) — if it is large, re-scope (pass `scope`) or use mode:interactive/status instead of reading the whole tree. Pass diff:true after your first snapshot to get back ONLY what changed since your last look (mode:delta with added/removed, or mode:unchanged) — far fewer tokens and no stale tree to mis-read; a route change resets it to a full snapshot automatically.',
  inputSchema: {
    limit: z
      .number()
      .int()
      .min(1)
      .max(SNAPSHOT_LIMIT_MAX)
      .optional()
      .describe(
        'At most this many elements in the tree. A capped tree is a document-order PREFIX and says so: `truncated: true`, and `unread` lists the refs it did not enter (re-read one with `scope`).',
      ),
    scope: z
      .string()
      .optional()
      .describe(
        'CSS selector or element ref to restrict the snapshot to a subtree. Omit to snapshot the whole page.',
      ),
    mode: z
      .nativeEnum(SnapshotMode)
      .optional()
      .describe(
        'full = all elements; interactive = only clickable/focusable elements; status = only route + title. Default: full.',
      ),
    diff: z
      .boolean()
      .optional()
      .describe(
        'Return only what changed since your last snapshot of the same scope/mode (mode:delta|unchanged). First call (or after a route change) still returns the full tree.',
      ),
    ids: z
      .boolean()
      .optional()
      .describe(
        'Add [testid=…] to each control that carries one: a stable identity for a harness mapping the app. Off by default; it costs tokens.',
      ),
    audit: z
      .boolean()
      .optional()
      .describe(
        'Also measure the page for what a person would see broken: text cut off with no ellipsis, controls drawn over each other, text under WCAG contrast. Returns `audit: [{ kind, ref, what, detail }]`. Off by default; it forces layout.',
      ),
    charts: z
      .boolean()
      .optional()
      .describe(
        'Also read each SVG chart as geometry: every bar, dot, line and slice as its box in percent of the chart box, with no colour. A wrong value moves a shape; a chart drawn larger or in other colours reads the same. Returns `charts: [{ label, shapes, cut? }]`. Off by default; it forces layout.',
      ),
    ...sessionIdShape,
  },
  outputSchema: {
    tree: z
      .string()
      .optional()
      .describe('Indented ARIA tree of every element on the page (or the scoped subtree).'),
    status: z
      .object({
        route: z.string(),
        title: z.string().optional(),
        visibleDialogs: z.array(z.string()).optional(),
        overlayHidingPage: z.string().optional(),
      })
      .optional(),
    mode: z
      .string()
      .optional()
      .describe('full | delta | unchanged — which kind of diff response this is.'),
    delta: z
      .object({
        added: z.array(z.string()),
        removed: z.array(z.string()),
        addedCount: z.number(),
        removedCount: z.number(),
      })
      .optional()
      .describe('Only present on a diff:true call that found changes.'),
    changed: z
      .array(z.string())
      .optional()
      .describe(
        'Elements whose value changed in place (same ref, different content) — not a structural add/remove.',
      ),
    changedCount: z.number().optional().describe('Number of elements in `changed`.'),
    reason: z
      .string()
      .optional()
      .describe('Why mode is "full": first snapshot for this route, or route changed.'),
    cost: z
      .object({ bytes: z.number(), tokens: z.number() })
      .optional()
      .describe('Estimated size of this result — re-scope if large.'),
    // buildSnapshot has always returned these; leaving them undeclared stripped them from
    // structuredContent, so a schema-aware client saw a tree that ended abruptly with no way to
    // tell a small page from a capped one. Every "that element isn't rendered" conclusion drawn
    // from a capped tree inherits the omission.
    nodes: z.number().optional().describe('How many nodes this tree actually contains.'),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when the page exceeded the snapshot cap. The tree is then a document-order PREFIX: an element being absent from it does NOT mean it is absent from the page.',
      ),
    // The refs a capped read never entered — re-read one with `scope`. Undeclared, a validating
    // client stripped it, and a truncated tree arrived with no way to finish reading it.
    unread: z.array(z.string()).optional(),
    unreadElements: z.number().optional(),
    // The count stopped at its budget, so `unreadElements` is a lower bound.
    unreadElementsCapped: z.boolean().optional(),
    unreadOverflow: z.boolean().optional(),
    note: z
      .string()
      .optional()
      .describe(
        'Why this result is not what it looks like. Four causes, all of which otherwise read as "the page is empty": a diff computed over a capped tree ("unchanged" is then partial); an interactive-mode tree emptied by leanness; a page whose elements all computed hidden; and, on an unscoped snapshot, an UNMOUNTED app whose DOM holds almost nothing — that last one will not improve by waiting, so read reticle_console for an uncaught error instead.',
      ),
    scopeMissing: z
      .boolean()
      .optional()
      .describe(
        'True when a scope was given but resolved to nothing — the tree is EMPTY on purpose, not because the page is empty. Do not read an absent element as absent from the page; re-check the scope.',
      ),
    growthWarning: z
      .string()
      .optional()
      .describe(
        'Present when this same scope was smaller moments ago — content likely arrived after your last look, and a presence/absence conclusion drawn from that earlier snapshot may have been taken mid-load. Re-check rather than trusting the earlier read.',
      ),
  },
  // async so a synchronous resolve() failure (no session connected) surfaces as a REJECTED promise —
  // the handler contract every caller relies on — not a throw that escapes a direct invocation.
  handler: async (deps, args) => {
    // Resolve ONCE and key the diff cache on the RESOLVED session id. Keying on `sessionId ?? 'default'`
    // meant two different auto-selected sessions (agent omits sessionId) shared the 'default' slot, so
    // diff:true computed a delta against the WRONG session's prior snapshot — a cross-session false
    // change. Pass the resolved id to the command too, so the cache key and the snapshotted session
    // can't drift apart via a second auto-selection.
    const resolved = deps.sessions.resolve(asString(args['sessionId']));
    const mode = asString(args['mode']) ?? SnapshotMode.FULL;
    const limit = asNumber(args['limit']);
    return commandOrThrow(deps, resolved.id, ReticleCommand.SNAPSHOT, {
      scope: args['scope'],
      mode,
      ...(true === args['ids'] ? { ids: true } : {}),
      ...(true === args['audit'] ? { audit: true } : {}),
      ...(true === args['charts'] ? { charts: true } : {}),
      ...(limit === undefined ? {} : { maxNodes: limit }),
    }).then((raw) =>
      withSizeCost(
        overLimit(
          noteUnmountedRoot(
            noteHiddenPage(
              noteEmptyLeanTree(
                applySnapshotDelta(
                  raw,
                  {
                    sessionId: resolved.id,
                    scope: asString(args['scope']) ?? '',
                    mode,
                    diff: true === args['diff'],
                  },
                  deps.snapshots ?? SNAPSHOT_CACHE,
                ),
                mode,
              ),
              mode,
            ),
            mode,
            resolved,
            asString(args['scope']),
          ),
          limit,
        ),
      ),
    );
  },
};
