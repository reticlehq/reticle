/**
 * The ReticleVerificationRun artifact — the stable, versioned contract a host platform (an OEM/design
 * partner) or CI consumes after Reticle verifies a generated/edited app. It is assembled from data Reticle
 * already produces (flow replay, asserts, evidence timeline, source mapping); this file only defines
 * the WIRE/DISK shape so it can be frozen under semver. Persisted at `.reticle/runs/<runId>.json` and
 * returned by the programmatic Replay/Verify API.
 *
 * Conventions match the rest of `@reticlehq/core`: enums are `as const` objects narrowed with
 * `z.nativeEnum`, timestamps are epoch-ms NUMBERS (the clock is injected — never read inside pure
 * logic), no `any` (opaque evidence is `z.unknown`), and every domain string is a named constant.
 */

import * as z from 'zod';
import { SubjectRefSchema } from 'open-verification';
import { PredicateKind } from './consequence.js';
import { Verified } from './verified-constants.js';
import { RunDisparitySchema } from './disparity.js';

/** The kind of goal a Harness drive is asked to satisfy. */
export const GoalKind = {
  /** A question the task asks the drive to answer with page evidence. */
  ANSWER: 'answer',
} as const;
export type GoalKind = (typeof GoalKind)[keyof typeof GoalKind];

/** The held check that proved an answer on the page. */
export const AnswerProofSchema = z.object({
  tool: z.string().min(1),
  kind: z.string().min(1),
  contains: z.string().min(1).optional(),
  count: z.number().int().min(0).optional(),
  verified: z.literal(Verified.YES),
});
export type AnswerProof = z.infer<typeof AnswerProofSchema>;

/** A question task's verified answer, carried only when a held check agrees. */
export const HarnessAnswerSchema = z.object({
  text: z.string().min(1).max(500),
  proof: AnswerProofSchema,
});
export type HarnessAnswer = z.infer<typeof HarnessAnswerSchema>;

/** Schema version stamped into every run file so a reader can reject/upgrade old artifacts. */
export const RUN_FILE_VERSION = 3;

/**
 * The version this artifact used before checks were recorded in the assertion vocabulary.
 *
 * Version 1 spelled a network check `network` where an assertion says `net`, and had a `layout` kind
 * nothing could produce. Files already on disk are still read: the two old spellings are translated
 * on the way in, so a stored run from before this change opens rather than reading as empty. Empty
 * is the dangerous outcome -- it looks like a run that found nothing.
 */
const RUN_FILE_VERSION_BEFORE_ONE_VOCABULARY = 1;

/**
 * The version this artifact used before a check could say it was undetermined.
 *
 * Version 2 recorded a check as `pass` or `fail` and nothing else, so a check nobody could evaluate
 * had no spelling and was dropped on the way in. That is the exact loss this whole system exists to
 * prevent, committed by Reticle's own artifact: "I could not see" left the document silently, and a
 * reader counting checks counted blind spots as the app's clean bill of health.
 *
 * Files already on disk are still read. `pass` and `fail` translate to `yes` and `no`, which is what
 * they always meant.
 */
const RUN_FILE_VERSION_BEFORE_UNDETERMINED_CHECKS = 2;

/** The old spelling of each check outcome, for reading a version 2 file. */
const OLD_CHECK_STATUS_SPELLING: Readonly<Record<string, string>> = {
  pass: Verified.YES,
  fail: Verified.NO,
};

/** The old spelling of each check kind, for reading a version 1 file. */
const OLD_CHECK_KIND_SPELLING: Readonly<Record<string, string>> = {
  network: PredicateKind.NET,
  // `layout` was never produced by anything, so a file cannot contain one. Mapped to the nearest
  // truthful thing rather than dropped, so a hand-written file does not fail to open.
  layout: PredicateKind.ELEMENT,
};

/**
 * A run's identity, branded so it can't be confused with another id (e.g. a flow name) that also feeds
 * path helpers. The schema brands on parse; mint a fresh one with asRunId at a trusted/validated point.
 */
export const RunIdSchema = z.string().brand<'RunId'>();
export type RunId = z.infer<typeof RunIdSchema>;
/** Mint a RunId from a raw string — call only at a validated boundary (e.g. behind isValidRunId). */
export const asRunId = (value: string): RunId => value as RunId;

/**
 * Retention bound for .reticle/runs/ so disk stays bounded over a long-running pipeline. Pruned
 * oldest-first only once the count exceeds RUN_RETENTION + RUN_RETENTION_SLACK, then back down to
 * RUN_RETENTION — so the O(n) prune is amortized (≈ once per SLACK writes), not paid on every write.
 */
export const RUN_RETENTION = 500;
export const RUN_RETENTION_SLACK = 100;

/** Structured outcome when reading a run file fails (never thrown). Mirrors ProjectReadError. */
export const RunReadError = {
  MISSING: 'run-missing', // no .reticle/runs/<id>.json on disk
  MALFORMED: 'run-malformed', // present but not valid JSON / fails schema
} as const;
export type RunReadError = (typeof RunReadError)[keyof typeof RunReadError];

/** The overall verdict on a verification run. PARTIAL = some flows passed, some failed/were gated. */
export const VerdictStatus = {
  PASS: 'pass',
  FAIL: 'fail',
  PARTIAL: 'partial',
  /**
   * Nothing was proved either way -- no flow and no check produced an outcome, so there is nothing
   * to pass and nothing to fail.
   *
   * This is deliberately NOT a pass. A run that checked nothing and a run that checked everything
   * successfully are different facts, and flattening them into one word is how a green light comes
   * to mean "we did not look". It matches how a single action is already judged, where "could not
   * tell" has always been its own answer.
   */
  UNKNOWN: 'unknown',
} as const;
export type VerdictStatus = (typeof VerdictStatus)[keyof typeof VerdictStatus];

/** Per-flow outcome inside a run. HEALED = a drifted anchor was consequence-verified and rebound. */
export const RunFlowStatus = {
  PASS: 'pass',
  FAIL: 'fail',
  SKIPPED: 'skipped',
  HEALED: 'healed',
} as const;
export type RunFlowStatus = (typeof RunFlowStatus)[keyof typeof RunFlowStatus];

/**
 * What one drive came to, and the only place that is decided. A check that came back no is the only
 * failure. Checks nobody could decide, or a goal the model judged missed with no check against it,
 * are NOT PROVED (`skipped`): undecided evidence calls for a better check, never a code change, and
 * a drive with nothing failed was reported "1 broken" before this rule was one rule.
 */
export function driveFlowStatus(checks: {
  held: number;
  failed: number;
  goalMet?: boolean | undefined;
}): RunFlowStatus {
  if (0 < checks.failed) {
    return RunFlowStatus.FAIL;
  }
  return 0 < checks.held && false !== checks.goalMet ? RunFlowStatus.PASS : RunFlowStatus.SKIPPED;
}

/**
 * What a check came out as.
 *
 * `Verified` and not a second list. A binary one here would lose `unknown` and `no-fault` -- the
 * two the specification says make the other two mean anything -- at the moment the verdict is
 * written down. Re-exported so the places that read it from this file still can.
 */
export { Verified };

/**
 * A risk surface a changed file / observed behaviour touches. The governance seed: a host can gate
 * a deploy when a high-severity surface is hit. Mirrors the surfaces real AI-app-builder incidents
 * cluster around (production data loss, auth/payment/RLS mistakes).
 */
export const RiskSurface = {
  AUTH: 'auth',
  PAYMENT: 'payment',
  DB: 'db',
  MIGRATION: 'migration',
  RLS: 'rls',
  SECRETS: 'secrets',
  DESTRUCTIVE: 'destructive',
  EXTERNAL: 'external',
} as const;
export type RiskSurface = (typeof RiskSurface)[keyof typeof RiskSurface];

/** Severity of a flagged risk. */
export const RiskSeverity = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  CRITICAL: 'critical',
} as const;
export type RiskSeverity = (typeof RiskSeverity)[keyof typeof RiskSeverity];

/** What caused the run (so a host can distinguish an agent's inner loop from a CI gate). */
export const RunTrigger = {
  EDIT: 'edit',
  CI: 'ci',
  MANUAL: 'manual',
  OEM: 'oem',
} as const;
export type RunTrigger = (typeof RunTrigger)[keyof typeof RunTrigger];

/** How a changed file changed (drives the risk tagger). */
export const RunChangeKind = {
  ADDED: 'added',
  MODIFIED: 'modified',
  DELETED: 'deleted',
} as const;
export type RunChangeKind = (typeof RunChangeKind)[keyof typeof RunChangeKind];

/** Who/what drove the run. */
export const RunAgentKind = {
  CODING_AGENT: 'coding-agent',
  OEM_PIPELINE: 'oem-pipeline',
  HUMAN: 'human',
} as const;
export type RunAgentKind = (typeof RunAgentKind)[keyof typeof RunAgentKind];

/** The app framework, when known. */
export const RunFramework = {
  REACT: 'react',
  NEXT: 'next',
  VITE: 'vite',
  OTHER: 'other',
} as const;
export type RunFramework = (typeof RunFramework)[keyof typeof RunFramework];

/** Where the run executed. */
export const RunEnv = {
  PREVIEW: 'preview',
  CI: 'ci',
  LOCAL: 'local',
} as const;
export type RunEnv = (typeof RunEnv)[keyof typeof RunEnv];

/** Verdict confidence. */
export const RunConfidence = {
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
} as const;
export type RunConfidence = (typeof RunConfidence)[keyof typeof RunConfidence];

/**
 * The data profile a run was produced under. DEV exposes dev-only fields (source file:line, raw
 * network bodies, full state dumps); PROD_PREVIEW redacts them. The artifact records which profile
 * produced it so a consumer can never mistake a redacted run for a complete one.
 */
export const RunProfile = {
  DEV: 'dev',
  PROD_PREVIEW: 'prod-preview',
} as const;
export type RunProfile = (typeof RunProfile)[keyof typeof RunProfile];

/** A source coordinate, when source mapping is available (DEV profile only). */
export const SourceLocationSchema = z.object({
  file: z.string(),
  line: z.number().optional(),
  component: z.string().optional(),
});
export type SourceLocation = z.infer<typeof SourceLocationSchema>;

/** A file the change set touched, with the risk surfaces it implicates. */
export const RunChangedFileSchema = z.object({
  path: z.string(),
  changeKind: z.nativeEnum(RunChangeKind),
  risk: z.array(z.nativeEnum(RiskSurface)).default([]),
});
export type RunChangedFile = z.infer<typeof RunChangedFileSchema>;

/**
 * How much of a replay a synced run carries, so a teammate can replay it from the cloud without the
 * artifact growing with the flow: past these, the per-step list stops and the recording is omitted
 * (said so by `recordingOmitted`), never cut mid-flow into a journey nobody drove.
 */
export const RUN_STEP_RESULTS_MAX = 200;
export const RUN_TEXT_MAX = 300;
export const RUN_RECORDING_MAX_BYTES = 64 * 1024;

/**
 * Where a step screenshot's pixels came from. `browser` is a real screenshot (CDP, a leased page, or
 * the desktop shell's own window capture); `rendered` is the page drawn in-page by the SDK, which can
 * miss cross-origin images and fonts, so a reader is told it is approximate.
 */
export const ScreenshotSource = {
  BROWSER: 'browser',
  RENDERED: 'rendered',
  /**
   * The window of a desktop application, taken by the computer realm. A PNG: it stays on this
   * machine, and a run sent to the platform leaves it out.
   */
  DESKTOP: 'desktop',
} as const;
export type ScreenshotSource = (typeof ScreenshotSource)[keyof typeof ScreenshotSource];

export const RENDERED_LIMITATIONS =
  'Rendered screenshots omit cross-origin images, canvas pixels and shadow roots. Images that are not ready or exceed the size limit can also be missing.';

/** One step's screenshot as a run artifact records it. `file` is relative to the run's directory. */
export const StepScreenshotSchema = z.object({
  limitations: z.string().optional(),
  file: z.string(),
  source: z.nativeEnum(ScreenshotSource),
  width: z.number(),
  height: z.number(),
  sha256: z.string(),
});
export type StepScreenshot = z.infer<typeof StepScreenshotSchema>;

/** Every screenshot a run took, in order — including the actions that produced no verdict. */
export const RunScreenshotSchema = StepScreenshotSchema.extend({
  seq: z.number(),
  tool: z.string(),
  /** The flow step it belongs to, as `<flow>#<step>`, when it was taken during a replay. */
  step: z.string().optional(),
  /** Taken for a call that produced a verdict — what lets the run pair it with its check. */
  verdict: z.boolean().optional(),
  /** The check this picture is of (see `RunCheck.checkId`), when it could be paired with one. */
  checkId: z.string().optional(),
  /** The journal action it was taken for: how a run pairs it with its check (`RunCheck.actionId`). */
  actionId: z.string().optional(),
});
export type RunScreenshot = z.infer<typeof RunScreenshotSchema>;

/** One step of a replayed flow, as synced: its outcome and the pages it ran on and led to. */
export const RunStepResultSchema = z.object({
  step: z.number(),
  anchor: z.string(),
  ok: z.boolean(),
  page: z.string().optional(),
  endPage: z.string().optional(),
  consequence: z.string().optional(),
  error: z.string().optional(),
  /** The drift's reason kind, when the step drifted. */
  drift: z.string().optional(),
  /** What the page looked like when this step's outcome was decided. */
  screenshot: StepScreenshotSchema.optional(),
});
export type RunStepResult = z.infer<typeof RunStepResultSchema>;

/**
 * The flow a run replayed, as recorded: enough to replay it again somewhere else.
 *
 * `steps` are FlowSteps, left opaque here: this module loads before the flow schema, and importing
 * it made a cycle that crashed the built CLI at startup while every source-level test passed.
 */
export const RunFlowRecordingSchema = z.object({
  startPath: z.string().optional(),
  steps: z.array(z.unknown()),
});

/** A flow that was replayed as part of the run. */
export const RunFlowResultSchema = z.object({
  name: z.string(),
  /** The saved flow this replayed copy was generated from — see the flow file's `template`. */
  template: z.string().optional(),
  status: z.nativeEnum(RunFlowStatus),
  steps: z.number(),
  durationMs: z.number(),
  oracle: z.string().optional(),
  healed: z
    .object({ from: z.string(), to: z.string(), consequenceVerified: z.boolean() })
    .optional(),
  evidenceRef: z.string().optional(),
  failureReason: z.string().optional(),
  /** Each step's result and page — see RUN_STEP_RESULTS_MAX. */
  stepResults: z.array(RunStepResultSchema).optional(),
  /** The flow as recorded, when it fits in RUN_RECORDING_MAX_BYTES. */
  recording: RunFlowRecordingSchema.optional(),
  /** True when the recording was too large to carry. */
  recordingOmitted: z.boolean().optional(),
});
export type RunFlowResult = z.infer<typeof RunFlowResultSchema>;

/** A standalone assertion not tied to a flow. `evidence` is opaque (narrowed per kind by the caller). */
export const RunCheckSchema = z.object({
  /**
   * Which source of truth answering this claim required.
   *
   * Optional, because a check folded from a journal written before the kind was recorded has none,
   * and the only alternatives are refusing the whole run or filling in a kind nobody observed. An
   * absent field says nobody wrote it down; a present one is what the predicate actually read.
   */
  kind: z.preprocess(
    (given) => ('string' === typeof given ? (OLD_CHECK_KIND_SPELLING[given] ?? given) : given),
    z.nativeEnum(PredicateKind).optional(),
  ),
  predicate: z.string(),
  status: z.preprocess(
    (given) => ('string' === typeof given ? (OLD_CHECK_STATUS_SPELLING[given] ?? given) : given),
    z.nativeEnum(Verified),
  ),
  evidence: z.unknown().optional(),
  /**
   * Was this claim written down BEFORE the action, or after it?
   *
   * The difference between a check and a rationalisation. Afterwards, anything that happened can be
   * described as what you meant; a claim made in advance can only be met or missed.
   *
   * Optional, and absence is not `false`. `false` says the claim came afterwards. Absent says nobody
   * recorded which, and those are different facts about the evidence.
   */
  declaredBeforeActing: z.boolean().optional(),
  /**
   * What the check required and what it saw, in the engine's words, when it said — "an element
   * matching {"testid":"pay"} in state 'enabled'" and "present, visible, disabled". Without them an
   * issue a CI run found had no Expected or Actual to show. Optional: older runs carry neither.
   */
  expected: z.string().optional(),
  observed: z.string().optional(),
  /**
   * What kind of evidence bought this answer.
   *
   * A green paid for with "something matching was on screen" is not the same green as one paid for
   * with "the request went out", and a report that flattens them lets the cheap one pass for the
   * dear one. Free-form because the grades belong to whoever produced the verdict.
   */
  grade: z.string().optional(),
  /**
   * What could not be seen while this was being checked.
   *
   * The property with no prior art: every other test report in existence is silent about its own
   * blind spots. An empty list means nothing was hidden; absence means nobody looked.
   */
  couldNotSee: z.array(z.string()).optional(),
  /**
   * Why the verdict came out this way, in the engine's vocabulary.
   *
   * Carried so a reader -- and the fold that looks for late answers -- can tell an outcome that
   * has not arrived from a capture that could not be read. Both are `unknown`, and only the
   * first is a question that waiting can settle.
   */
  reason: z.string().optional(),
  /** This check's own name, so a later verdict can cite it. See revision.ts. */
  checkId: z.string().optional(),
  /** The journal action that produced it, kept on this machine to pair it with its screenshot. */
  actionId: z.string().optional(),
  /**
   * What this check proves: the agent's `intent` (a sentence, or the id of a declared intent), else a
   * sentence the engine built from the predicate in the failure voice — see `intentDerived`.
   */
  intent: z.string().optional(),
  /** True when `intent` was built from the predicate, not given by the agent. */
  intentDerived: z.boolean().optional(),
  /** The index of the `allOf` part that failed, so a title can name the one thing that did not happen. */
  failedPart: z.number().int().min(0).optional(),
  /** What the page looked like when this check was decided. */
  screenshot: StepScreenshotSchema.optional(),
  /**
   * The earlier check this one corrects, as `<runId>#<checkId>`.
   *
   * Present only on a correction, and the check it names is NOT edited: both stand, so a reader
   * can see that the first answer was given, when it changed, and why.
   */
  supersedes: z.string().optional(),
});
export type RunCheck = z.infer<typeof RunCheckSchema>;

/** A flagged risk. `gated` = a policy gate tripped on this surface. */
export const RunRiskSchema = z.object({
  surface: z.nativeEnum(RiskSurface),
  severity: z.nativeEnum(RiskSeverity),
  detail: z.string(),
  evidence: z
    .object({
      file: z.string().optional(),
      line: z.number().optional(),
      network: z.string().optional(),
    })
    .optional(),
  gated: z.boolean().default(false),
});
export type RunRisk = z.infer<typeof RunRiskSchema>;

/** The cross-layer evidence behind the verdict. Raw bodies / full state appear only under DEV profile. */
export const VerificationEvidenceSchema = z.object({
  consoleErrors: z
    .array(z.object({ level: z.string(), message: z.string(), at: z.number() }))
    .default([]),
  networkAnomalies: z
    .array(
      z.object({
        method: z.string(),
        url: z.string(),
        status: z.number().optional(),
        issue: z.string(),
      }),
    )
    .default([]),
  stateAssertions: z
    .array(
      z.object({
        store: z.string(),
        path: z.string(),
        expected: z.unknown().optional(),
        actual: z.unknown().optional(),
        ok: z.boolean(),
      }),
    )
    .default([]),
  timeline: z
    .array(z.object({ at: z.number(), kind: z.string(), summary: z.string() }))
    .default([]),
});

/** One paste-ready fix instruction for the host's coding agent. */
export const RepairPacketSchema = z.object({
  flow: z.string().optional(),
  step: z.number().optional(),
  expected: z.string(),
  actual: z.string(),
  sourceLocation: SourceLocationSchema.optional(),
  suggestedPrompt: z.string(),
});
export type RepairPacket = z.infer<typeof RepairPacketSchema>;

/** The verdict block — what a deploy gate reads. */
export const RunVerdictSchema = z.object({
  status: z.nativeEnum(VerdictStatus),
  reasons: z.array(z.string()).default([]),
  confidence: z.nativeEnum(RunConfidence),
  blockingRisks: z.number().default(0),
  /**
   * Which check this verdict is about, so a later one can say it corrects this.
   *
   * Optional because a run's overall verdict is not about one check. A verdict with no check named
   * cannot be cited, and therefore cannot be corrected -- see revision.ts.
   */
  checkId: z.string().optional(),
  /**
   * The verdict this one replaces, written as `<runId>#<checkId>`.
   *
   * Present only on a correction. The verdict it names is NOT edited: it stays exactly as it was
   * given, and this is a second, later answer that cites it. Rewriting the first in place would
   * erase the fact that it was ever given, and "we always knew" is the shape of the problem this
   * whole system exists to prevent.
   */
  supersedes: z.string().optional(),
});
export type RunVerdict = z.infer<typeof RunVerdictSchema>;

/** Optional tamper-evidence signature over the run (for audit; populated later). */
export const RunSignatureSchema = z.object({
  alg: z.string(),
  value: z.string(),
  signedAt: z.number(),
});

/**
 * The top-level verification-run artifact. Stable contract — additive changes only within a
 * RUN_FILE_VERSION; a breaking change bumps it. Arrays default to empty so a minimal run (e.g. a
 * single smoke flow) still validates. Version 1 files are still read; see the note on the constant.
 */
export const ReticleVerificationRunSchema = z.object({
  // All three versions are read; only the current one is written. Each older version differs from
  // its successor in exactly one way -- how a check's kind is spelled, then how its outcome is --
  // and both are translated above, so there is nothing else to migrate.
  schemaVersion: z.union([
    z.literal(RUN_FILE_VERSION),
    z.literal(RUN_FILE_VERSION_BEFORE_UNDETERMINED_CHECKS),
    z.literal(RUN_FILE_VERSION_BEFORE_ONE_VOCABULARY),
  ]),
  runId: RunIdSchema,
  createdAt: z.number(), // epoch ms — INJECTED, never computed in pure logic
  durationMs: z.number(),
  profile: z.nativeEnum(RunProfile),

  project: z.object({
    name: z.string(),
    framework: z.nativeEnum(RunFramework),
    commit: z.string().optional(),
    /**
     * The git branch of the checkout that served the page. Several agents can drive one project at
     * once, each in its own worktree; the branch tells their runs apart. Optional and additive: an
     * older reader strips it and keeps the run.
     */
    branch: z.string().optional(),
    env: z.nativeEnum(RunEnv).optional(),
    previewUrl: z.string().optional(),
  }),

  agent: z.object({
    id: z.string(),
    kind: z.nativeEnum(RunAgentKind),
    model: z.string().optional(),
  }),

  /**
   * The episode that produced this run: `.reticle/episodes/<episodeId>.jsonl` on the machine that
   * ran it. Joins the run to every tool call the agent made, exactly. Absent when no episode was
   * written (the journal off, a CI run with no agent).
   */
  episodeId: z.string().optional(),

  /**
   * The coding agent's own session id, as its MCP server announced it (Claude Code's
   * `CLAUDE_CODE_SESSION_ID`, the `session_id` its hooks receive). Joins the run to the agent
   * hooks' `agent-<session>.jsonl` exactly, even with two sessions of one agent in a project.
   */
  agentSession: z.string().optional(),

  trigger: z.object({
    kind: z.nativeEnum(RunTrigger),
    diffRef: z.string().optional(),
    note: z.string().optional(),
  }),

  /**
   * Which round of source edits this evidence belongs to.
   *
   * Evidence gathered before the change under test is true about the OLD code. Reporting it as true
   * about the new code is a false pass, and it is the kind nobody notices because everything looks
   * green. Absent when the run had no way to know.
   */
  editEpoch: z.number().optional(),

  /**
   * What was verified, in the protocol's own vocabulary.
   *
   * The artifact recorded the project, the agent, the trigger and the edit round, and never what
   * KIND of thing was on the other end -- so a run against a Tauri desktop app and one against a
   * web page were indistinguishable to every reader of this file. `surface` is the field that
   * separates them, and `instance` is the one that says which document the evidence belongs to,
   * which is the difference between evidence about this page and evidence that survived a
   * navigation.
   *
   * `SubjectRef` is the specification's, imported rather than restated. Optional because a run
   * assembled without a live session -- in CI, from flows alone -- genuinely does not know, and
   * an invented subject is worse than an absent one.
   */
  subject: SubjectRefSchema.optional(),

  /**
   * The prompt this verification answered, when the agent relayed one. Loose here because this
   * schema loads with every page; its shape is `PromptContextSchema` in `@reticlehq/core/artifacts`,
   * which the daemon writes and reads it with.
   */
  context: z.record(z.string(), z.unknown()).optional(),
  changedFiles: z.array(RunChangedFileSchema).default([]),
  flows: z.array(RunFlowResultSchema).default([]),
  checks: z.array(RunCheckSchema).default([]),
  risks: z.array(RunRiskSchema).default([]),
  evidence: VerificationEvidenceSchema,
  repair: z.object({ failurePackets: z.array(RepairPacketSchema).default([]) }).optional(),
  /** What the page looked like after each action, assert and replayed step. Absent on older runs. */
  screenshots: z.array(RunScreenshotSchema).optional(),
  verdict: RunVerdictSchema,
  signature: RunSignatureSchema.optional(),
  /**
   * On a Harness run: each goal the session's coding agent also judged, and how the two compare.
   * Optional and additive; an older platform strips it and keeps the body.
   */
  disparity: z.array(RunDisparitySchema).optional(),
  /**
   * What the coding agent itself said the session showed (`reticle_session { end, claim }`), kept
   * beside the graded `verdict` so claimed-vs-graded can be compared. Never read as the verdict.
   */
  agentClaim: z.nativeEnum(VerdictStatus).optional(),
});
export type ReticleVerificationRun = z.infer<typeof ReticleVerificationRunSchema>;

export type VerificationEvidence = z.infer<typeof VerificationEvidenceSchema>;
export type RunSignature = z.infer<typeof RunSignatureSchema>;
