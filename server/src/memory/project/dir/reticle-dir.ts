import { basename, dirname, join } from 'node:path';
import { type ProjectId, realmOf, type FlowName, type SessionId } from '@reticlehq/core';
import {
  CONTRACT_FILE_VERSION,
  ContractFileSchema,
  ContractReadError,
  FLOW_NAME_PATTERN,
  SAFE_SEGMENT_PATTERN,
  ReticleDir,
  STEP_SCREENSHOT,
  type CapabilitiesContract,
  type ManifestGovernance,
  type RunId,
} from '@reticlehq/core';
import type { FileSystemPort } from '@/memory/project/fs/fs-port.js';

/** Resolved absolute paths inside a `.reticle/` root. Pure: join only, no IO, no cwd. */
export interface ReticleDirPaths {
  /**.../.reticle */
  root: string;
  /**.../.reticle/contract.json */
  contract: string;
  /**.../.reticle/flows */
  flows: string;
  /**.../.reticle/baselines */
  baselines: string;
  /**.../.reticle/project.json (cross-run outcome memory) */
  project: string;
  /**.../.reticle/impact.json (what Reticle has done for this user, local only) */
  impact: string;
  /**.../.reticle/intent.json — the LEGACY single ledger, read until the first write migrates it into .reticle/intent/ */
  intent: string;
  /**.../.reticle/visual (PNG baselines + diffs) */
  visual: string;
  /**.../.reticle/runs (verification-run artifacts) */
  runs: string;
  /**.../.reticle/sessions (durable causal journal, one dir per session) */
  sessions: string;
  /**.../.reticle/envelopes.json (learned per-route expected envelopes) */
  envelopes: string;
  /**.../.reticle/ambient.json (learned ambient-churn region map) */
  ambient: string;
  /** .../.reticle/capsules (fail-to-pass bug capsules) */
  capsules: string;
  /**.../.reticle/flake.json (per-flow flake ledger) */
  flake: string;
  /**.../.reticle/coverage.json (app-wide coverage ledger, all six levels) */
  coverage: string;
  /**.../.reticle/assertion-tiers.json (last-passing assertion tiers; anti-reward-hacking baseline) */
  tiers: string;
  /**.../.reticle/request.json (the user's latest request, relayed by the agent, classified) */
  request: string;
  /** .reticle/plans/ — every Harness drive plan made here, and how it went. */
  plans: string;
}

export function reticleDirPaths(root: string): ReticleDirPaths {
  return {
    root,
    contract: join(root, ReticleDir.CONTRACT_FILE),
    flows: join(root, ReticleDir.FLOWS_SUBDIR),
    baselines: join(root, ReticleDir.BASELINES_SUBDIR),
    project: join(root, ReticleDir.PROJECT_FILE),
    impact: join(root, ReticleDir.IMPACT_FILE),
    intent: join(root, ReticleDir.INTENT_FILE),
    visual: join(root, ReticleDir.VISUAL_SUBDIR),
    runs: join(root, ReticleDir.RUNS_SUBDIR),
    sessions: join(root, ReticleDir.SESSIONS_SUBDIR),
    envelopes: join(root, ReticleDir.ENVELOPES_FILE),
    ambient: join(root, ReticleDir.AMBIENT_FILE),
    capsules: join(root, ReticleDir.CAPSULES_SUBDIR),
    flake: join(root, ReticleDir.FLAKE_FILE),
    coverage: join(root, ReticleDir.COVERAGE_FILE),
    tiers: join(root, ReticleDir.TIERS_FILE),
    // Beside `intent/`, not in it: `intent/` is committed, and this is the user's own words.
    request: join(root, ReticleDir.REQUEST_FILE),
    plans: join(root, ReticleDir.PLANS_SUBDIR),
  };
}

/**
 * A Harness drive's own record beside its run —.reticle/runs/<runId>.drive.json. Not a run: every
 * reader that counts or syncs run files skips it.
 */
export const DRIVE_RECORD_SUFFIX = '.drive.json';

/** Where evidence goes when no project could be named: `~/.reticle/unmatched/<id>`. */
export const UNMATCHED_SUBDIR = 'unmatched';

/** Whether a root is one of those buckets: evidence from a page that never said its project. */
export function isUnmatchedRoot(root: string): boolean {
  const parent = dirname(root);
  return UNMATCHED_SUBDIR === basename(parent) && ReticleDir.ROOT === basename(dirname(parent));
}

/** The verification-run artifact path for `runId`.reticle/runs/<runId>.json). */
export function runPath(root: string, runId: RunId): string {
  return join(root, ReticleDir.RUNS_SUBDIR, `${runId}.json`);
}

/** The journal directory for `sessionId` (.reticle/sessions/<id>). Guard the id first. */
export function sessionDirPath(root: string, sessionId: SessionId): string {
  return join(root, ReticleDir.SESSIONS_SUBDIR, sessionId);
}

/** The append-only event ledger path for a session (.reticle/sessions/<id>/events.jsonl). */
export function journalEventsPath(root: string, sessionId: SessionId): string {
  return join(sessionDirPath(root, sessionId), ReticleDir.JOURNAL_EVENTS_FILE);
}

/** The append-only action ledger path for a session (.reticle/sessions/<id>/actions.jsonl). */
export function journalActionsPath(root: string, sessionId: SessionId): string {
  return join(sessionDirPath(root, sessionId), ReticleDir.JOURNAL_ACTIONS_FILE);
}

/**
 * The event ledger's closure report for a session (.reticle/sessions/<id>/events.closed.json).
 *
 * A sidecar rather than a header inside `events.jsonl`, because the ledger is append-only and
 * readers track a byte offset into it: a header would have to be rewritten in place, which shrinks
 * or shifts the file and silently invalidates every cursor pointing at it.
 */
export function journalClosedPath(root: string, sessionId: SessionId): string {
  return join(sessionDirPath(root, sessionId), ReticleDir.JOURNAL_EVENTS_CLOSED_FILE);
}

/**
 * A sessionId must be a single safe path segment before it is joined into a disk path (rejects
 * '../', slashes, absolute, dotfiles). Session labels are user/tab-supplied, so this guard runs
 * before any journal write.
 *
 * `SAFE_SEGMENT_PATTERN`, NOT the flow pattern the two once shared. Flow names became namespaced —
 * `onboarding/signup` is a real address — and for a moment that widened this guard along with it,
 * which would have let a tab-supplied label pick a nested directory to write into. A flow name is
 * an address; a session id is a directory name. Same shape once, different questions now.
 */
export function isValidSessionId(sessionId: string): sessionId is SessionId {
  return SAFE_SEGMENT_PATTERN.test(sessionId) && !sessionId.includes('..');
}

/**
 * A runId must be a single safe path segment — same guard as flow names (rejects '../', '/', '\\',
 * absolute, dotfiles). uuid-style ids (hyphens/underscores) pass. Guards every disk op before join.
 */
export function isValidRunId(runId: string): runId is RunId {
  return SAFE_SEGMENT_PATTERN.test(runId) && !runId.includes('..');
}

/** The PNG baseline path for `name`.reticle/visual/<name>.png). */
export function visualPath(root: string, name: string, runtime?: string): string {
  return join(visualDir(root, runtime), `${name}.png`);
}

/**
 * The directory a visual artifact belongs in, scoped by the runtime that produced it.
 *
 * An Electron window, a Tauri webview and a browser tab render the same url differently — different
 * chrome, different fonts, a different device pixel ratio, a webview that is not the browser at all.
 * One shared baseline makes every cross-runtime diff wrong, and the quiet direction is the dangerous
 * one: a baseline overwritten from another runtime turns a later real regression into a pass.
 *
 * Scoped the way flows already are. A DESKTOP runtime gets a subdir; web, an unknown runtime, and
 * everything captured before this existed stay on the flat path — the SDK has no screenshotter, so
 * every pre-existing baseline came from a driven browser, and moving them would orphan them.
 */
export function visualDir(root: string, runtime?: string): string {
  const visual = join(root, ReticleDir.VISUAL_SUBDIR);
  return realmOf(runtime).hasOwnBaselineDirectory && runtime !== undefined
    ? join(visual, runtime)
    : visual;
}

/**
 * Where one run's step screenshots live: `.reticle/visual/runs/<runId>/`. Throws on an unsafe run id,
 * like every other path built from one.
 */
export function stepShotDir(root: string, runId: string): string {
  if (!isValidRunId(runId)) throw new Error(`invalid run id: ${JSON.stringify(runId)}`);
  return join(root, ReticleDir.VISUAL_SUBDIR, STEP_SCREENSHOT.RUNS_DIR, runId);
}

/** The overlay-diff PNG path for `name`.reticle/visual/<name>.diff.png). */
export function visualDiffPath(root: string, name: string, runtime?: string): string {
  return join(visualDir(root, runtime), `${name}.diff.png`);
}

/**
 * Path to a flow file. With a `projectId`, the flow lives in a per-project subdir
 * (`.reticle/flows/<projectId>/<name>.json`) so a shared daemon serving many apps can't collide two
 * apps' flows of the same name; without one it's the flat legacy path (`.reticle/flows/<name>.json`),
 * which is also where pre-existing (untagged) flows stay. Callers pass ONLY a validated projectId.
 */
export function flowPath(root: string, name: FlowName, projectId?: ProjectId): string {
  const flowsDir = join(root, ReticleDir.FLOWS_SUBDIR);
  return projectId === undefined
    ? join(flowsDir, `${name}.json`)
    : join(flowsDir, projectId, `${name}.json`);
}

/** The directory a flow write targets: the per-project subdir, or the flat flows root for global. */
export function flowDir(root: string, projectId?: ProjectId): string {
  const flowsDir = join(root, ReticleDir.FLOWS_SUBDIR);
  return projectId === undefined ? flowsDir : join(flowsDir, projectId);
}

/**
 * The directory that must exist before a flow of this name can be written.
 *
 * `flowDir` answers where flows live; this answers where THIS one goes, and they stopped being the
 * same thing when names became namespaced. `onboarding/signup` is a file inside `onboarding/`, and
 * creating only the flows root leaves the write failing on a directory nobody made — which reads as
 * "saving is broken" rather than "a namespace has never been created".
 *
 * Derived from the resolved path rather than by splitting the name, so it cannot disagree with
 * `flowPath` about where the file actually goes.
 */
export function flowParentDir(root: string, name: FlowName, projectId?: ProjectId): string {
  return dirname(flowPath(root, name, projectId));
}

/**
 * A flow name may be NAMESPACED — `onboarding/signup` — and still never escapes `.reticle/`.
 *
 * Traversal is impossible by construction rather than by this filter: no segment may contain a dot,
 * so `..` cannot be spelled, and every segment must start with a letter or digit, so a leading,
 * trailing or doubled separator cannot either. The explicit `..` check is kept as a belt on top of
 * braces, costing nothing and surviving a future loosening of the pattern.
 */
/** The most characters one segment of core's FLOW_NAME_PATTERN holds. */
export const FLOW_NAME_SEGMENT_MAX = 64;

export function isValidFlowName(name: string): name is FlowName {
  return FLOW_NAME_PATTERN.test(name) && !name.includes('..');
}

export function baselinePath(root: string, name: string): string {
  return join(root, ReticleDir.BASELINES_SUBDIR, `${name}.json`);
}

/**
 * Idempotent: creates `.reticle/` and `.reticle/flows/` (recursive mkdir, safe to re-run).
 *
 * `baselines/` is NOT created: `BaselineStore` is an in-memory `Map` that dies with the daemon, so
 * the directory could only ever be empty, and advertising it as a shareable artifact store is worse
 * than not having it.
 */
export async function ensureReticleDir(fs: FileSystemPort, root: string): Promise<void> {
  const p = reticleDirPaths(root);
  await fs.mkdir(p.root);
  await fs.mkdir(p.flows);
}

const JSON_INDENT = 2;

/**
 * Serialize capabilities into a byte-stable, diffable string: arrays sorted lexicographically,
 * flows sorted by name, object keys emitted in a fixed declared order (NOT insertion order),
 * 2-space indent, trailing newline. Two semantically-equal registries → identical bytes.
 */
function stableSerialize(capabilities: CapabilitiesContract, generatedAt: number): string {
  const envelope = {
    version: CONTRACT_FILE_VERSION,
    generatedAt,
    capabilities: {
      testids: [...capabilities.testids].sort(),
      signals: [...capabilities.signals].sort(),
      stores: [...capabilities.stores].sort(),
      flows: [...capabilities.flows]
        .map((f) => ({ name: f.name, steps: [...f.steps] }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      ...(capabilities.governance !== undefined
        ? { governance: serializeGovernance(capabilities.governance) }
        : {}),
    },
  };
  return `${JSON.stringify(envelope, null, JSON_INDENT)}\n`;
}

/** Field-ordered, sorted rebuild of declared governance for byte-stable serialization. */
function serializeGovernance(g: ManifestGovernance): ManifestGovernance {
  return {
    ...(g.owner !== undefined ? { owner: g.owner } : {}),
    ...(g.safety !== undefined ? { safety: [...g.safety].sort() } : {}),
    ...(g.scope !== undefined ? { scope: [...g.scope].sort() } : {}),
    ...(g.redact !== undefined ? { redact: [...g.redact].sort() } : {}),
    ...(g.risk !== undefined
      ? {
          risk: [...g.risk]
            .map((z) => ({
              surface: z.surface,
              ...(z.paths !== undefined ? { paths: [...z.paths].sort() } : {}),
              ...(z.note !== undefined ? { note: z.note } : {}),
            }))
            .sort((a, b) => (a.surface < b.surface ? -1 : a.surface > b.surface ? 1 : 0)),
        }
      : {}),
  };
}

/** Write the contract to .reticle/contract.json (auto-creating .reticle/ first). */
export async function writeContract(
  fs: FileSystemPort,
  root: string,
  capabilities: CapabilitiesContract,
  now: () => number,
): Promise<void> {
  await ensureReticleDir(fs, root);
  await fs.writeFile(reticleDirPaths(root).contract, stableSerialize(capabilities, now()));
}

export type ReadContractResult =
  | { ok: true; capabilities: CapabilitiesContract; generatedAt: number }
  | { ok: false; reason: ContractReadError };

/** Never throws. Missing → MISSING. Bad JSON / failed schema → MALFORMED. */
export async function readContract(fs: FileSystemPort, root: string): Promise<ReadContractResult> {
  const path = reticleDirPaths(root).contract;
  if (!(await fs.exists(path))) return { ok: false, reason: ContractReadError.MISSING };

  let text: string;
  try {
    text = await fs.readFile(path);
  } catch (error) {
    // Handles the exists/read TOCTOU race: a vanished file reads as MISSING, anything else MALFORMED.
    return {
      ok: false,
      reason: fs.isNotFound(error) ? ContractReadError.MISSING : ContractReadError.MALFORMED,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: ContractReadError.MALFORMED };
  }

  const result = ContractFileSchema.safeParse(parsed);
  if (!result.success) return { ok: false, reason: ContractReadError.MALFORMED };
  return { ok: true, capabilities: result.data.capabilities, generatedAt: result.data.generatedAt };
}
