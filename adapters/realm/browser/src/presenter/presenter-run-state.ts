import { SessionState } from '@reticlehq/core/page';
import { pageHref } from '@/security/page-location.js';
import { LOG_KIND, LOG_RESULT, type LogKind, type LogResult } from './chrome/presenter-log.js';
import { getCapabilities, type Capabilities } from '@/registry/capabilities.js';
import { OutputDetail, type PresenterSettings } from './presenter-settings.js';

/** The in-page run-state export (Copy/Export buttons). The full event ring-buffer is server-side. */
export interface PresenterRunState {
  session: string;
  url: string;
  state: SessionState;
  startedMs: number;
  durationMs: number;
  counts: {
    reads: number;
    acts: number;
    narrations: number;
    human: number;
    passes: number;
    fails: number;
  };
  capabilities: Capabilities;
  log: { at: number; kind: LogKind; text: string; result?: LogResult }[];
}

/** Everything the controller hands the builder - the live fields a run state is computed from. */
interface RunStateInput {
  sessionId: string;
  state: SessionState;
  startMs: number | undefined;
  endMs: number | undefined;
  now: number;
  runLog: { at: number; kind: LogKind; text: string; result?: LogResult }[];
}

/**
 * Compute the exported run-state from the controller's live fields: per-kind + pass/fail counts over
 * the activity log, the session duration, and the current capability surface.
 */
export function buildRunState(input: RunStateInput): PresenterRunState {
  const start = input.startMs ?? input.now;
  const counts = { reads: 0, acts: 0, narrations: 0, human: 0, passes: 0, fails: 0 };
  for (const e of input.runLog) {
    if (e.kind === LOG_KIND.READ) {
      counts.reads += 1;
    } else if (e.kind === LOG_KIND.ACT) {
      counts.acts += 1;
    } else if (e.kind === LOG_KIND.NARRATION) {
      counts.narrations += 1;
    } else if (e.kind === LOG_KIND.HUMAN) {
      counts.human += 1;
    }
    if (e.result === LOG_RESULT.PASS) {
      counts.passes += 1;
    } else if (e.result === LOG_RESULT.FAIL) {
      counts.fails += 1;
    }
  }
  return {
    session: input.sessionId,
    url: 'undefined' === typeof location ? '' : pageHref(),
    state: input.state,
    startedMs: start,
    durationMs: Math.max(0, (input.endMs ?? input.now) - start),
    counts,
    capabilities: getCapabilities(),
    log: input.runLog.map((e) => ({ ...e })),
  };
}

/** The run state at the detail the person chose for a copy: minimal, standard or verbose. */
export function runStateFor(
  base: PresenterRunState,
  settings: PresenterSettings,
): PresenterRunState | Record<string, unknown> {
  if (settings.outputDetail === OutputDetail.MINIMAL) {
    return {
      session: base.session,
      url: base.url,
      state: base.state,
      startedMs: base.startedMs,
      durationMs: base.durationMs,
      counts: base.counts,
    };
  }
  if (settings.outputDetail === OutputDetail.VERBOSE && settings.reactComponents) {
    return { ...base, includeReactComponents: true };
  }
  return base;
}
