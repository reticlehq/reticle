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
  HandoffBy,
  HandoffKind,
  PasteArgsSchema,
  ReticleCommand,
  asRecord,
  DOWNLOAD_NOT_FINISHED,
  ReticleDir,
  UploadArg,
  asString,
  downloadNext,
  fileChooserNext,
  popupNext,
} from '@reticlehq/core';
import { basename, join } from 'node:path';
import {
  FILE_CHOOSER_WAIT_MS,
  LINK_HANDOFF_WAIT_MS,
  forgetHandoffs,
  handoffSeq,
  handoffsAfter,
  markReported,
  navigationSeq,
  openedSinceReported,
  pendingFileChooser,
  type OpenedAfter,
} from '@/portal/pool/lease-page-error.js';
import type { Session } from '@/portal/session/session.js';
import type { ToolDeps } from './tool-kit.js';
import { tryRealInput as tryRealInputOnly, HOVER_NEEDS_POINTER_MSG } from './real-input-attempt.js';
import { fillPendingFileChooser, rewriteUploadArgs, uploadViaLease } from './upload-file.js';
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
  assertPasteArgs(actArgs);
  const rawInner = asRecord(actArgs['args']);
  const uploadDeps = { fs: deps.fs, reticleRoot: sessionRoot(deps, session.id) };

  // A file picker the page opened waits for its file, and blocks the page as in a browser: an
  // `upload` fills it before any bridge frame cap runs (#1556).
  const pickerBefore = pendingFileChooser(session.id);
  if (ActionType.UPLOAD === actArgs['action'] && pickerBefore !== undefined) {
    await fillPendingFileChooser(uploadDeps, pickerBefore.chooser, rawInner);
    forgetHandoffs(session.id);
    const result = {
      action: ActionType.UPLOAD,
      dispatched: true,
      settled: true,
      filledFileChooser: true,
    };
    return { kind: 'command_result', id: ActionType.UPLOAD, ok: true, result };
  }

  // On a leased tab with native file-input delivery, stream disk paths straight through Playwright
  // `setInputFiles` instead of base64-encoding into a bridge WebSocket frame (#1556).
  if (
    ActionType.UPLOAD === actArgs['action'] &&
    asString(rawInner[UploadArg.PATH]) !== undefined &&
    true === deps.pool?.hasFileUpload?.(session.id)
  ) {
    const marks = handoffMarks(session.id);
    const answer = await uploadViaLease(deps, session, command, actArgs, timeoutMs);
    if (!answer.ok) {
      return answer;
    }
    const result = await withHandoffs(deps, session, actArgs, marks, asRecord(answer.result));
    return result === undefined ? answer : { ...answer, result };
  }

  const rewritten = await rewriteUploadArgs(
    uploadDeps,
    'string' === typeof actArgs['action'] ? actArgs['action'] : '',
    rawInner,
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
  const bridgeArgs: Record<string, unknown> = { ...actArgs, args: rewritten };
  // What the lease opened before this action is not this action's: take the mark first.
  const marks = handoffMarks(session.id);
  // What the acted element shows (test id, source) is noted in `Session.command`, Harness acts too.
  const answer = await session.command(command, bridgeArgs, timeoutMs);
  if (!answer.ok) {
    return answer;
  }
  const result = await withHandoffs(deps, session, actArgs, marks, asRecord(answer.result));
  return result === undefined ? answer : { ...answer, result };
}

/**
 * `tryRealInput`, and what the real pointer or key opened outside the page. A press on a lease
 * goes through the page's real keyboard and returned before anything was reported: Enter on a
 * download link said nothing.
 */
export async function tryRealInput(
  ...[deps, session, ref, action, args]: Parameters<typeof tryRealInputOnly>
): ReturnType<typeof tryRealInputOnly> {
  const marks = handoffMarks(session.id);
  const real = await tryRealInputOnly(deps, session, ref, action, args);
  if (real.result === undefined) {
    return real;
  }
  const said = await withHandoffs(deps, session, { ref, action }, marks, asRecord(real.result));
  return said === undefined ? real : { ...real, result: said };
}

/** Where the lease stood before an action: what it opened, and where it went, until now. */
interface HandoffMarks {
  seq: number;
  navigations: number;
}

function handoffMarks(leaseId: string): HandoffMarks {
  return { seq: handoffSeq(leaseId), navigations: navigationSeq(leaseId) };
}

/** Link attributes that say where a click on it goes. */
const LINK_ATTRS = ['href', 'target', 'download'] as const;

/**
 * Whether a link that did nothing yet can still open something: a download, a new window, or
 * another document (which turns out to be a download, or navigates and ends the wait). A link that
 * only runs code (`href="#"`, `javascript:`) cannot. A link that cannot be read is taken as one
 * that can, so a slow download is never missed for want of a read.
 */
async function linkMayOpen(session: Session, ref: string): Promise<boolean> {
  const answer = await session
    .command(ReticleCommand.MATCH, { query: { scope: ref, self: true, attrs: [...LINK_ATTRS] } })
    .catch(() => undefined);
  const elements = asRecord(answer?.result)['elements'];
  const attrs = asRecord(Array.isArray(elements) ? asRecord(elements[0])['attrs'] : undefined);
  if (true !== answer?.ok || !Array.isArray(elements) || 0 === elements.length) {
    return true;
  }
  const target = asString(attrs['target'])?.toLowerCase();
  if ('download' in attrs || (target !== undefined && !SAME_WINDOW_TARGETS.has(target))) {
    return true;
  }
  const href = asString(attrs['href']) ?? '';
  if (0 === href.length || href.startsWith('#') || /^javascript:/i.test(href)) {
    return false;
  }
  try {
    const to = new URL(href, session.url);
    const here = new URL(session.url ?? '');
    return to.origin + to.pathname + to.search !== here.origin + here.pathname + here.search;
  } catch {
    return true;
  }
}

/** Targets that keep the click in the same window. */
const SAME_WINDOW_TARGETS: ReadonlySet<string> = new Set(['', '_self', '_parent', '_top']);

/** The answer with `left` and `openedEarlier` added, or undefined when nothing opened. */
async function withHandoffs(
  deps: ToolDeps,
  session: Session,
  actArgs: Record<string, unknown>,
  marks: HandoffMarks,
  answered: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  const named = asString(actArgs['ref']);
  const ref = named === undefined || 0 === named.length ? '<ref>' : named;
  const since = openedSinceReported(session.id, marks.seq);
  // What opened after the last answer and before this action: said now, or never.
  const earlier = await leftOf(deps, session, since, ref, HandoffBy.EARLIER);
  // Only an action a person makes with the pointer or a key opens a picker, a window or a
  // download, and the browser reports it a moment after the action's answer.
  let left: Record<string, unknown> | undefined;
  if (OPENING_ACTIONS.has(String(actArgs['action']))) {
    let after = await handoffsAfter(session.id, marks.seq, FILE_CHOOSER_WAIT_MS, marks.navigations);
    const quiet =
      undefined === after.fileChooser && undefined === after.popup && undefined === after.download;
    if (
      quiet &&
      'link' === answered['role'] &&
      navigationSeq(session.id) === marks.navigations &&
      (await linkMayOpen(session, ref))
    ) {
      const rest = LINK_HANDOFF_WAIT_MS - FILE_CHOOSER_WAIT_MS;
      after = await handoffsAfter(session.id, marks.seq, rest, marks.navigations);
    }
    left = await leftOf(deps, session, after, ref, HandoffBy.THIS);
  }
  markReported(session.id);
  if (left === undefined && earlier === undefined) {
    return undefined;
  }
  // A click that opened something did something: "may do nothing" beside it is wrong.
  const { warning: _warning, ...rest } = answered;
  return {
    ...(left === undefined ? answered : rest),
    ...(left === undefined ? {} : { left }),
    ...(earlier === undefined ? {} : { openedEarlier: earlier }),
  };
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
  by: HandoffBy,
): Promise<Record<string, unknown> | undefined> {
  if (seen.fileChooser !== undefined) {
    const next = fileChooserNext(ref, by);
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
      next: downloadNext(path, by),
    };
  }
  if (seen.popup !== undefined) {
    const url = await seen.popup.popup.url();
    const sameSite = sameSiteOf(url, session.url);
    return { kind: HandoffKind.POPUP, url, sameSite, next: popupNext(url, sameSite, by) };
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

/**
 * Refuse a malformed `paste` here, before the page receives it, with the reason the schema gives
 * (#2285). The page checks the args too. A page with an older SDK does not know the action, so its
 * answer names the action, not the argument that is wrong.
 */
function assertPasteArgs(actArgs: Record<string, unknown>): void {
  if (ActionType.PASTE !== actArgs['action']) {
    return;
  }
  const parsed = PasteArgsSchema.safeParse(asRecord(actArgs['args']));
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? parsed.error.message);
  }
}
