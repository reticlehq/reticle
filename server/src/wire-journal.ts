/**
 * Journal wiring for the composition root.
 *
 * A sibling of `index.ts` rather than a move into `memory/journal/`: this is COMPOSITION, not
 * journalling. It reaches the bridge, the flow store, the telemetry funnel and the recording tape to
 * join them together, and putting those reaches inside the journal domain would make that domain
 * depend on four areas it has no business knowing. `index.ts` already holds every one of them, and
 * the 1000-line backstop is what asked for the split.
 */
import { artifactRootResolver } from './memory/project/artifact-root-resolver.js';
import { claimedArtifactRoot } from './memory/project/root-claims.js';
import { servingDirectoryOf } from './portal/session/serving-directory.js';
import { originOf } from './portal/session/session-manager.js';
import { Bridge } from './portal/bridge/bridge.js';
import type { Session } from './portal/session/session.js';
import { FlowStore } from './language/flows/flows.js';
import { SAFE_SEGMENT_PATTERN, type FlowFile } from '@reticlehq/core';
import { ArtifactRootReason } from './memory/project/artifact-root.js';
import type { FileSystemPort } from './memory/project/fs/fs-port.js';
import { makeJournalAttach } from './memory/journal/attach-journal.js';
import { setEpisodeLogEnabled } from './memory/journal/episode-log.js';
import { endLiveSessions, makeSessionEnd, recordDriveRun } from './memory/journal/session-end.js';
import { runLedger } from './judgement/runs/run-ledger.js';
import { attachDriveRunFlush } from './memory/journal/drive-run-flush.js';
import type { TapeStep } from './memory/journal/drive-flow.js';
import type { OnboardingStep } from '@reticlehq/core/telemetry';
import { AmbientStore } from './memory/journal/ambient-store.js';
import { ensureWorkspaceGitignore } from './memory/journal/on-disk/workspace-gitignore.js';
import {
  pruneWorkspace,
  type PruneWorkspaceOptions,
} from './memory/journal/on-disk/startup-maintenance.js';
import { dirname } from 'node:path';
import { findProjectConfig } from '@/command/cli/ports/resolve/cli-port.js';
import { readBackgroundTraffic } from '@/portal/session/facts/background-traffic.js';

/**
 * Wire journal capture, ambient seeding and the journal-tail flush onto a bridge.
 *
 * Both entry points need all three, and both used to hand-roll them. `startDaemon` only ever wired the
 * first, so on the path every user actually takes (`reticle serve` / `reticle mcp`) the journal tail was
 * dropped at session end and the learned ambient map was never persisted OR seeded — meaning ambient
 * learning could not converge across sessions and the last events of every session were lost. The two
 * call sites had already drifted once before, which is why this is one function rather than a
 * copy-paste both are asked to keep in step.
 */
export function attachJournal(
  bridge: Bridge,
  deps: {
    fs: FileSystemPort;
    reticleRoot: string;
    enabled: boolean;
    takeAmbientTape?: (
      sessionId: string,
    ) => { steps: readonly TapeStep[]; startPath?: string } | undefined;
    reportStep?: (step: OnboardingStep) => Promise<boolean>;
    /** Tell cloud sync a run landed, so it cycles instead of waiting for its timer. */
    onRunPersisted?: () => void;
    flows?: FlowStore;
    /** Who is driving, stamped on each flow teardown saves. */
    author?: () => FlowFile['author'];
    /** What this project is willing to keep — the `retain` block of its `.reticle.json`. */
    retain?: PruneWorkspaceOptions;
  },
): () => Promise<void> {
  const journalAttach = makeJournalAttach(deps);
  // The episode log is part of the journal: the same switch turns both off.
  setEpisodeLogEnabled(deps.enabled);
  const ambientStore = new AmbientStore(deps.fs, deps.reticleRoot);
  // Built once, not per session: the resolver walks config discovery and the user-level registry,
  // and neither changes between two tabs connecting a second apart.
  const resolveArtifactRoot = artifactRootResolver(deps.reticleRoot, {
    servingDirectory: servingDirectoryOf,
  });
  const stampProject = (session: Session): void => {
    // Stamp the project's own `.reticle` before ANY counter fires for this session. Without it every
    // verdict is recorded against wherever the daemon was started, which is how one app's evidence
    // reached a different account's production dashboard.
    // The origin is passed for the case where the page never stamped a project id: it is the only
    // distinguishing fact left, and without it every such app shares one bucket.
    // A lease opened by `try`, a chat drive or `verify` carries the root of whoever opened it; the
    // resolver would send a page with no project id to `unmatched/`, which nothing syncs.
    const claimed = claimedArtifactRoot(session.id, session.url);
    const target =
      claimed === undefined
        ? resolveArtifactRoot(session.projectId, originOf(session.url))
        : { root: claimed, reason: ArtifactRootReason.MATCHED_PROJECT };
    // Without a project id, unrelated apps can share the daemon's fallback folder.
    // A named unmatched bucket belongs to one project. An ambiguous checkout does not.
    const shareReviews =
      target.reason === ArtifactRootReason.MATCHED_PROJECT ||
      (target.reason === ArtifactRootReason.NO_MATCH &&
        SAFE_SEGMENT_PATTERN.test(session.projectId ?? ''));
    session.stampArtifactRoot(target.root, {
      shareReviews,
      persistUnassigned: !shareReviews && !session.projectId,
    });
    // The project's config sits beside its `.reticle/`, so the declaration is read from the tab's
    // own project rather than from wherever the daemon was started.
    session.background = readBackgroundTraffic(findProjectConfig(dirname(target.root)));
    // Here rather than on the start path, which was neither the moment we were about to write into a
    // repository nor the root we were about to write into: it created `.reticle/` — holding nothing
    // but the ignore file — wherever the daemon was launched, coming back every boot after the user
    // deleted it, while the journals this ignore protects landed in another tree, uncovered.
    if (deps.enabled) {
      void ensureWorkspaceGitignore(deps.fs, target.root);
    }
    journalAttach(session);
  };
  bridge.attachSessionCreate((session) => {
    stampProject(session);
    // Seed the learned ambient map so a fresh session starts knowing which regions churn, instead of
    // re-learning from zero. Best-effort + async: a late seed still helps, a failure is silent.
    if (deps.enabled) {
      void ambientStore
        .load()
        .then((counts) => session.seedAmbient(counts))
        .catch(() => undefined);
    }
  });
  // A page that connected without a project and names one later (an app's own connect() ran before
  // the build plugin's) is stamped again, so its evidence leaves the unmatched bucket from now on.
  bridge.attachProjectAdopted(stampProject);
  // Teardown: flush the journal tail to disk + persist what this session learned.
  const teardown = makeSessionEnd({
    ...deps,
    // A drive is saved in the session's own project, where replay will look for it.
    ...(deps.flows === undefined
      ? {}
      : {
          flowsAt: (root: string) =>
            new FlowStore(
              deps.fs,
              root,
              { now: Date.now },
              deps.onRunPersisted === undefined ? {} : { onWrote: deps.onRunPersisted },
            ),
        }),
    ...(deps.retain === undefined ? {} : { retain: deps.retain }),
    // A drive flow saved here belongs in the run report like one saved by `reticle_flow_save`.
    flowSaved: (name) => runLedger.flowSaved(name),
    // Retention runs from teardown, and it must not delete the journal of a session that is still
    // being written. The registry is the only thing that knows which those are.
    liveSessionIds: () => new Set(bridge.sessions.all().map((s) => s.id)),
  });
  bridge.attachSessionEnd(teardown);
  /*
   * And the same write, DURING the session rather than only at the end of it.
   *
   * Teardown was the only writer of a run artifact, so every verdict produced while a tab stayed
   * open was invisible to cloud sync — which can only push artifacts that exist. Reported as "sync
   * is not happening" and diagnosed as the agent forgetting to sync; there is no sync command to
   * forget. The evidence simply was not on disk yet.
   *
   * Safe to call repeatedly because the run id is derived from the session, so this rewrites one
   * artifact rather than accumulating them — a property `recordDriveRun` already had, for the
   * unrelated reason that a reconnecting tab must not publish two overlapping rows.
   */
  if (deps.enabled) {
    attachDriveRunFlush({
      resolve: (sessionId: string) => bridge.sessions.get(sessionId),
      all: () => bridge.sessions.all(),
      write: (session) => recordDriveRun(deps, session),
    });
  }
  // One call, because "what maintenance runs at startup" needs one answer. Inlined here, the byte
  // budget was simply missing — written, tested, and called by nothing, while the three count
  // bounds beside it ran every time. See startup-maintenance.ts.
  //
  // Deliberately NOT behind `deps.enabled`. Switching journalling off is what somebody does BECAUSE
  // the directory got too big, and both sweep sites were gated on it, so that setting was the one
  // under which nothing ever deleted what was already there. Visual diffs, feedback copies and run
  // artifacts do not need the journal to be written at all and kept accumulating regardless.
  void pruneWorkspace(
    deps.fs,
    deps.reticleRoot,
    new Set(bridge.sessions.all().map((s) => s.id)),
    deps.retain ?? {},
  );
  // For a closing daemon: tear down the tabs still open, awaited, before its last sync.
  return () => endLiveSessions(bridge.sessions, teardown);
}
