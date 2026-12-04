/**
 * The single dispatch point for every ACT and ACT_SEQUENCE command, extracted from
 * act-tools.ts at the 1000-line cap.
 *
 * Attribution: this dispatch does NOT open its own window — the CALLER wraps it in
 * `session.beginAction` / `finishAction` with the tool it serves (act, act_and_wait, act_sequence
 * pass their own `command`), so the window covers the whole flow around the dispatch, not just
 * the send.
 */

import {
  ActionType,
  HandoffKind,
  ReticleCommand,
  asRecord,
  DOWNLOAD_NOT_FINISHED,
  ReticleDir,
  asString,
  downloadNext,
  fileChooserNext,
  popupNext,
} from '@reticlehq/core';
import { basename, join } from 'node:path';
import {
  FILE_CHOOSER_WAIT_MS,
  forgetHandoffs,
  handoffSeq,
  handoffsAfter,
  markReported,
  openedSinceReported,
  pendingFileChooser,
  type OpenedAfter,
} from '@/portal/pool/lease-page-error.js';
import type { Session } from '@/portal/session/session.js';
import type { ToolDeps } from './tool-kit.js';
import { rewriteUploadArgs, tryRealInput, HOVER_NEEDS_POINTER_MSG } from './real-input-attempt.js';
import { sessionRoot } from '@/memory/project/session-root.js';
import { normalizeTypeSpelling } from './type-spelling.js';

/**
 * Single dispatch point for every ACT and ACT_SEQUENCE command.
 *
 * reticle_act, act_and_wait and act_sequence rewrite uploads here, once. The path resolves against
 * the session's project, not the daemon's folder, so a worktree uploads its own fixture (#1769).
 *
 * captureAct is called AFTER this, so the flow-recording captures the pre-rewrite args (the path
 * the agent actually wrote) rather than the base64 blob — replay would otherwise send 750 KiB of
 * base64 to the browser as if it were an inline content call.
 */
export async function actCommand(
  deps: ToolDeps,
  session: Session,
  command: ReticleCommand,
  rawActArgs: Record<string, unknown>,
  timeoutMs?: number,
  realTried = false, // the caller (reticle_act) already tried real input: do not press twice
): Promise<import('@reticlehq/core').CommandResult> {
  const actArgs = normalizeTypeSpelling(rawActArgs);
  const rewritten = await rewriteUploadArgs(
    { fs: deps.fs, reticleRoot: sessionRoot(deps, session.id) },
    'string' === typeof actArgs['action'] ? actArgs['action'] : '',
    asRecord(actArgs['args']),
  );
  // Sequence and act_and_wait dispatch through here without the ACT handler's tryRealInput.
  // A synthetic hover reports dispatched/settled while CSS :hover never applies — drive a real
  // pointer when one is available, otherwise refuse rather than lie. A press on a lease takes its
  // real keyboard, as reticle_act does: a synthetic Tab moves no focus.
  const hover = ActionType.HOVER === actArgs['action'];
  if (!realTried && (hover || ActionType.PRESS === actArgs['action'])) {
    const ref = asString(actArgs['ref']);
    if (hover && ref === undefined) {
      throw new Error(HOVER_NEEDS_POINTER_MSG);
    }
    const action = hover ? ActionType.HOVER : ActionType.PRESS;
    const real = await tryRealInput(deps, session, ref ?? '', action, actArgs);
    if (hover && real.result === undefined) {
      throw new Error(HOVER_NEEDS_POINTER_MSG);
    }
    if (real.result !== undefined) {
      const result = { dispatched: true, settled: real.settled, ...asRecord(real.result) };
      return { kind: 'command_result', id: action, ok: true, result };
    }
  }
  // A file picker the page opened waits for its file, and blocks the page as in a browser: an
  // `upload` fills it, whichever ref it names (the tools take no action without one).
  const pickerBefore = pendingFileChooser(session.id);
  if (ActionType.UPLOAD === actArgs['action'] && pickerBefore !== undefined) {
    await pickerBefore.chooser.setFiles([fileOf(rewritten)]);
    forgetHandoffs(session.id);
    const result = {
      action: ActionType.UPLOAD,
      dispatched: true,
      settled: true,
      filledFileChooser: true,
    };
    return { kind: 'command_result', id: ActionType.UPLOAD, ok: true, result };
  }
  const bridgeArgs: Record<string, unknown> = { ...actArgs, args: rewritten };
  // What the lease opened before this action is not this action's: take the mark first.
  const mark = handoffSeq(session.id);
  // What the acted element shows (test id, source) is noted in `Session.command`, Harness acts too.
  const answer = await session.command(command, bridgeArgs, timeoutMs);
  if (!answer.ok) {
    return answer;
  }
  const ref = asString(actArgs['ref']) ?? '<ref>';
  // What opened after the last answer and before this action: said now, or never.
  const earlier = await leftOf(deps, session, openedSinceReported(session.id, mark), ref);
  // Only an action a person makes with the pointer or a key opens a picker, a window or a
  // download, and the browser reports it a moment after the action's answer.
  const left = OPENING_ACTIONS.has(String(actArgs['action']))
    ? await leftOf(deps, session, await handoffsAfter(session.id, mark, FILE_CHOOSER_WAIT_MS), ref)
    : undefined;
  markReported(session.id);
  if (left === undefined && earlier === undefined) {
    return answer;
  }
  const result = {
    ...asRecord(answer.result),
    ...(left === undefined ? {} : { left }),
    ...(earlier === undefined ? {} : { openedEarlier: earlier }),
  };
  return { ...answer, result };
}

/** How long an action waits for a download it started to finish before it answers. */
const DOWNLOAD_WAIT_MS = 10_000;

/**
 * What the action opened outside the page, as the answer says it: a picker first (it blocks the
 * page), then a download, then a new window.
 */
async function leftOf(
  deps: ToolDeps,
  session: Session,
  seen: OpenedAfter,
  ref: string,
): Promise<Record<string, unknown> | undefined> {
  if (seen.fileChooser !== undefined) {
    const next = fileChooserNext(ref);
    return { kind: HandoffKind.FILE_CHOOSER, multiple: seen.fileChooser.multiple, next };
  }
  if (seen.download !== undefined) {
    const { download } = seen.download;
    const name = basename(download.suggestedFilename()) || 'download';
    const path = join(sessionRoot(deps, session.id), ReticleDir.DOWNLOADS_SUBDIR, name);
    const finished = await Promise.race([
      download.saveAs(path).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), DOWNLOAD_WAIT_MS)),
    ]).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    if ('string' === typeof finished) {
      return { kind: HandoffKind.DOWNLOAD, name, error: finished };
    }
    return {
      kind: HandoffKind.DOWNLOAD,
      name,
      path,
      ...(finished ? {} : { finished: false, note: DOWNLOAD_NOT_FINISHED }),
      next: downloadNext(path),
    };
  }
  if (seen.popup !== undefined) {
    const url = await seen.popup.popup.url();
    const sameSite = sameSiteOf(url, session.url);
    return { kind: HandoffKind.POPUP, url, sameSite, next: popupNext(url, sameSite) };
  }
  return undefined;
}

/** One site: the same host, with or without `www.`. A popup of another site is not read. */
function sameSiteOf(url: string, pageUrl: string | undefined): boolean {
  const host = (raw: string | undefined): string | undefined => {
    try {
      return new URL(raw ?? '').hostname.replace(/^www\./, '');
    } catch {
      return undefined;
    }
  };
  const there = host(url);
  return there !== undefined && there === host(pageUrl);
}

/** The actions that can open a picker, a window or a download: a click, a key, or a tap. */
const OPENING_ACTIONS: ReadonlySet<string> = new Set([
  ActionType.CLICK,
  ActionType.DBLCLICK,
  ActionType.PRESS,
  ActionType.TAP,
]);

/** The file for a picker, from upload args: a path already read to base64, or inline text. */
function fileOf(args: Record<string, unknown>): { name: string; mimeType: string; buffer: Buffer } {
  const content = asString(args['content']) ?? '';
  return {
    name: asString(args['name']) ?? 'file',
    mimeType: asString(args['type']) ?? 'application/octet-stream',
    buffer: Buffer.from(content, true === args['__base64'] ? 'base64' : 'utf8'),
  };
}
