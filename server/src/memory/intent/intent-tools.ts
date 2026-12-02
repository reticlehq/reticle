import { dirname, join } from 'node:path';
import { hudViewHook } from '@/hooks/hook-emit.js';
import { z } from 'zod';
import { promptContextFor, sharesRequests } from './record-request.js';
import { reticleDirPaths } from '@/memory/project/dir/reticle-dir.js';
import { IntentStore } from './intent-store.js';
import { IntentShardStore } from './intent-shard-store.js';
import { IntentStatus } from './intent-shard.js';
import { UNSORTED_SUBJECT } from './intent-subject.js';
import { AgentPlanSchema, ReticleCommand, ReticleTool } from '@reticlehq/core';
import { sessionIdShape } from '@/surface/tools/tool-kit.js';
import { PredicateSchema } from '@reticlehq/engine/question/predicate/predicate.js';
import { sessionRoot } from '@/memory/project/session-root.js';
import { asString } from '@reticlehq/core';
import { isActionLabel } from '@reticlehq/core/artifacts';
import type { ToolDef, ToolDeps } from '@/surface/tools/tool-kit.js';

/**
 * Declare what a change was SUPPOSED to make true, while somebody still knows.
 *
 * One tool with three actions rather than three tools, because the surface is capped and because an
 * agent that has to discover three names to use one idea uses none of them.
 *
 * There is deliberately no `discharge` action. A verdict discharges an intent by satisfying its
 * binding, and a discharge an agent has to remember to file would be the same forgetting problem
 * this exists to solve, moved one layer up.
 */

const DECLARE = 'declare';
const LIST = 'list';
const BIND = 'bind';
/* The sharded store's surface. Same tool, because a second tool name is a second thing to discover. */
const INDEX = 'index';
const SUBJECT = 'subject';
const GET = 'get';
const RECORD = 'record';
/** Why a step label is not stored, in words that say what to write instead. */
const STEP_LABEL_REFUSAL =
  'describes a step that was done, not what must be true. State the rule, e.g. "saving the form shows the new row in the list"';
const MIGRATE = 'migrate';
/**
 * The shape of `surface`, in the text a client reads. Agents sent `surface: "/settings"` and were
 * refused, because the schema named the field and nothing showed that it is an object (#2306).
 */
const SURFACE_SHAPE =
  'An object { route?, flow?, files? }, not a string. For example { route: "/settings" } or { flow: "checkout", files: ["src/checkout/Pay.tsx"] }. A route or a flow gives the intent a subject, so a later agent can find it.';

export const INTENT_TOOLS: ToolDef[] = [
  {
    name: ReticleTool.INTENT,
    description:
      'Record what a change is SUPPOSED to make true, as a durable statement ABOUT THE PRODUCT that a teammate who was not here will understand in six months — name the behaviour, not this run or its step number, and never "renders cleanly", which nothing can check. It is SHARED memory: pooled per project and read back by later agents. Capture it while you still know — then verification does not have to re-derive it from the DOM later. { action:"declare", intents:[{ id, statement, surface? }] } takes prose and needs NO predicate: at declare time there is often no route, no ref and no code yet, and a predicate demanded there is just a mechanism. Declare EARLY (as you build) and batch them — one call per feature is the whole budget. { action:"bind", id, binding } attaches the predicate that would prove it once you know how; an intent with no binding is not a failure, it is the most interesting row in the ledger — something meant that nothing can currently prove. { action:"list" } returns what is still open. Pass `request` (what the user asked, verbatim) once per task. Stored in .reticle/intent/, git-checked.',
    example: {
      action: DECLARE,
      intents: [
        { id: 'checkin', statement: 'clicking Send check-in makes the badge read "checked in"' },
      ],
    },
    inputSchema: {
      action: z.enum([DECLARE, LIST, BIND, INDEX, SUBJECT, GET, RECORD, MIGRATE]),
      subject: z
        .string()
        .optional()
        .describe('subject/record: what the intent is ABOUT — the shard it lives in.'),
      statement: z.string().optional().describe('record only: what must be true, in prose.'),
      why: z
        .string()
        .optional()
        .describe('record only: WHY it must be true. The thing somebody says once and forgets.'),
      source: z
        .string()
        .optional()
        .describe('record only: where it came from — a person, a ticket, a conversation.'),
      status: z
        .enum([IntentStatus.PROPOSED, IntentStatus.AGREED, IntentStatus.PROVED, IntentStatus.STALE])
        .optional()
        .describe('record only: how settled it is. Defaults to proposed.'),
      intents: z
        .array(
          z.object({
            id: z.string().min(1),
            statement: z.string().min(1),
            surface: z
              .object({
                route: z.string().optional(),
                flow: z.string().optional(),
                files: z.array(z.string()).optional(),
              })
              .optional()
              .describe(SURFACE_SHAPE),
          }),
        )
        // Non-empty in the schema too, so the advertised contract says what `declare` enforces.
        .min(1)
        .optional()
        .describe('declare only. Batchable — declare every intent for a feature in one call.'),
      request: z.string().optional().describe("declare: the user's words, verbatim."),
      plan: AgentPlanSchema.shape.steps
        .optional()
        .describe(
          'declare: the steps you plan, in order, one short line each. The HUD shows "step 4 of 9". Send it again when the plan changes.',
        ),
      id: z
        .string()
        .optional()
        .describe('bind, get and record: which intent. For bind, the intent the predicate proves.'),
      /*
       * The predicate schema, not `unknown`.
       *
       * The description has always said "in reticle_assert's shape" and the type said "anything",
       * so a client reading the surface to build this call learned the field's name and nothing
       * else — the same degradation the recursive `until` predicate suffered when it was converted
       * without the SDK's own options. This one was not a converter bug: it was declared that way.
       * Caught by `weakest-client-schemas.test.ts`, which is the first thing that ever looked.
       *
       * Accepting the real shape also means a malformed binding is refused at the boundary instead
       * of being written into the ledger and failing later against a verdict it can never satisfy.
       */
      binding: PredicateSchema.optional().describe(
        "bind only: the predicate that would prove it, in reticle_assert's shape.",
      ),
      ...sessionIdShape,
    },
    outputSchema: {
      intents: z
        .array(z.unknown())
        .optional()
        .describe(
          'The intents this call declared, or on `list` everything still open — each { id, statement, state, declaredAt, binding?, surface?, provenBy?, amended? }. `state` is declared (prose only), bound (a predicate exists), or proved (a verdict satisfied it).',
        ),
      bound: z.boolean().optional().describe('bind only: false when the id names no intent.'),
      refused: z
        .array(z.object({ id: z.string(), reason: z.string() }))
        .optional()
        .describe('declare only: statements not stored, and why.'),
      path: z.string().optional().describe('Where the ledger was written.'),
      plan: z
        .object({ steps: z.number(), shown: z.boolean() })
        .optional()
        .describe('declare with `plan`: how many steps, and whether a tab got them.'),
      filesNotFound: z.array(z.string()).optional().describe('surface.files not in the project'),
      noSubject: z
        .object({ ids: z.array(z.string()), fix: z.string() })
        .optional()
        .describe('declare only: intents filed under nothing, and how to file them'),
      entries: z
        .array(z.unknown())
        .optional()
        .describe(
          'index only: one line per intent — { id, subject, statement (summarised), status }. The cheap read: enough to decide WHICH subject to open, without loading any of them.',
        ),
      records: z
        .array(z.unknown())
        .optional()
        .describe('subject only: every full record for that subject.'),
      record: z.unknown().optional().describe('get/record: the single full record, or null.'),
      migrated: z
        .number()
        .optional()
        .describe('migrate only: how many flat-file intents were folded into shards.'),
      subjects: z
        .array(z.string())
        .optional()
        .describe('migrate only: which subjects received them.'),
    },
    handler: async (deps: ToolDeps, args) => {
      const root = sessionRoot(deps, asString(args['sessionId']));
      const store = new IntentStore(deps.fs, root, { now: deps.now });
      const shards = new IntentShardStore(deps.fs, root, { now: deps.now });
      const action = asString(args['action']);

      // An empty argument answered "there is none" (`null`, `[]`, `bound: false`), or a raw zod
      // path for `record`, instead of saying which argument the call left out.
      const need = (name: string): string => {
        const value = asString(args[name]);
        if (value !== undefined && 0 < value.trim().length) {
          return value;
        }
        throw new Error(
          `${ReticleTool.INTENT} ${String(action)}: \`${name}\` is required, and none was given — nothing was read or stored`,
        );
      };

      if (INDEX === action) {
        return { entries: (await shards.index()).entries, path: root };
      }
      if (SUBJECT === action) {
        return { records: await shards.subject(need('subject')), path: root };
      }
      if (GET === action) {
        return { record: await shards.get(need('id')) };
      }
      if (MIGRATE === action) {
        return { ...(await shards.migrate()), path: root };
      }
      if (RECORD === action) {
        const written = await shards.record({
          id: need('id'),
          statement: need('statement'),
          subject: asString(args['subject']),
          why: asString(args['why']),
          source: asString(args['source']),
          status: asString(args['status']) as IntentStatus | undefined,
          binding: args['binding'],
        });
        return { record: written, path: root };
      }

      if (BIND === action) {
        const id = need('id');
        return { bound: await store.bind(id, args['binding']) };
      }
      if (LIST === action) {
        // One ledger, so one read. This merged two stores while `declare` and `record` wrote two
        // different files; kept past that, it would add back every PROVED intent to a list that
        // promises only what is still open.
        return { intents: await store.open() };
      }
      const raw = args['intents'];
      const plan = showPlan(deps, args);
      const request = asString(args['request']);
      if (request !== undefined && 0 < request.trim().length) {
        await recordRequest(deps, root, request, Array.isArray(raw) ? raw : []);
        if (!Array.isArray(raw) || 0 === raw.length) {
          return { request: 'recorded', ...plan, path: root };
        }
      }
      if (plan.plan !== undefined && (!Array.isArray(raw) || 0 === raw.length)) {
        return { ...plan, path: root };
      }
      // Refused, not read as an empty list: `declare` with nothing to declare stored nothing and
      // answered `{ intents: [] }`, which an agent reads as a declaration that worked (#1118).
      if (!Array.isArray(raw) || 0 === raw.length) {
        throw new Error(
          `${ReticleTool.INTENT} declare: \`intents\` must be a non-empty array of { id, statement }, got ${raw === undefined ? 'nothing' : JSON.stringify(raw)} — nothing was stored`,
        );
      }
      const { entries, missing } = await withExistingFiles(
        deps,
        dirname(root),
        raw as { id: string; statement: string; surface?: never }[],
      );
      const declared = await store.declare(entries);
      // Said, not swallowed: an agent that declared something and finds nothing stored would
      // otherwise conclude the ledger lost it.
      const refused = entries
        .filter((entry) => isActionLabel(entry.statement))
        .map((entry) => ({ id: entry.id, reason: STEP_LABEL_REFUSAL }));
      // Asked, not refused: prose with nowhere to live is still worth keeping, but an agent
      // looking for it later finds it by its subject, and the Memory page warns about these.
      const unsorted = (declared as { id: string; subject?: string }[])
        .filter((intent) => UNSORTED_SUBJECT === intent.subject)
        .map((intent) => intent.id);
      return {
        intents: declared,
        ...plan,
        ...(0 === refused.length ? {} : { refused }),
        // Named, never kept as a fact's source: a path that is not in the project is a guess.
        ...(0 === missing.length ? {} : { filesNotFound: missing }),
        ...(0 === unsorted.length ? {} : { noSubject: { ids: unsorted, fix: NO_SUBJECT_FIX } }),
        path: root,
      };
    },
  },
];

/**
 * The entries with each `surface.files` path that is not in the project left out, and those paths.
 * An agent declared `src/pages/SavedItems.tsx` for `src/views/SavedItems.tsx`, and the dashboard
 * showed the wrong file as the fact's source.
 */
async function withExistingFiles<T extends { surface?: unknown }>(
  deps: ToolDeps,
  projectDir: string,
  entries: readonly T[],
): Promise<{ entries: T[]; missing: string[] }> {
  const missing: string[] = [];
  const kept = await Promise.all(
    entries.map(async (entry) => {
      const surface = entry.surface as { files?: unknown } | undefined;
      if (!Array.isArray(surface?.files)) {
        return entry;
      }
      const files: string[] = [];
      for (const file of surface.files) {
        if ('string' === typeof file && (await deps.fs.exists(join(projectDir, file)))) {
          files.push(file);
        } else if ('string' === typeof file) {
          missing.push(file);
        }
      }
      return { ...entry, surface: { ...surface, files } };
    }),
  );
  return { entries: kept, missing };
}

/**
 * Send the agent's plan to its tab, so the run bar says "4 of 9". Not stored: a plan belongs to one
 * run. `shown: false` when no tab could take it (none open, or more than one and no sessionId).
 */
function showPlan(
  deps: ToolDeps,
  args: Record<string, unknown>,
): { plan?: { steps: number; shown: boolean } } {
  if (args['plan'] === undefined) {
    return {};
  }
  const plan = AgentPlanSchema.parse({ steps: args['plan'] });
  try {
    const session = deps.sessions.resolve(asString(args['sessionId']));
    session.pushView(ReticleCommand.AGENT_PLAN, plan);
    // The control panel shows the plan from the hook bus, in every realm.
    hudViewHook(ReticleCommand.AGENT_PLAN, plan, session.id);
    return { plan: { steps: plan.steps.length, shown: true } };
  } catch {
    return { plan: { steps: plan.steps.length, shown: false } };
  }
}

const NO_SUBJECT_FIX =
  'Nothing says what these are about, so an agent looking for them cannot find them: declare each again with surface.route (the page it is about, for example "/settings") or surface.flow. A route made only of ids or a version, such as "/123" or "/v2", names no area: use surface.flow.';

/**
 * Keep the user's request, and every statement in it and in the declared intents, classified and
 * attributed, for the runs that verify it. Secrets are redacted before anything is written.
 *
 * Shared with the platform from a linked project unless `.reticle.json` says `"shareRequests": false`.
 */
async function recordRequest(
  deps: ToolDeps,
  root: string,
  request: string,
  declared: readonly unknown[],
): Promise<void> {
  const agentStatements = declared.flatMap((d) => {
    const statement = (d as { statement?: unknown } | null)?.statement;
    return 'string' === typeof statement ? [statement] : [];
  });
  const context = promptContextFor(
    request,
    agentStatements,
    deps.now(),
    sharesRequests(dirname(root), root),
  );
  const path = reticleDirPaths(root).request;
  await deps.fs.mkdir(dirname(path));
  await deps.fs.writeFile(path, `${JSON.stringify(context, null, 2)}\n`);
}
