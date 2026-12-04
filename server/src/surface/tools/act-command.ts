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
  asString,
  fileChooserNext,
} from '@reticlehq/core';
import {
  FILE_CHOOSER_WAIT_MS,
  fileChooserAfter,
  forgetHandoffs,
  pendingFileChooser,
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
  // What the acted element shows (test id, source) is noted in `Session.command`, Harness acts too.
  const answer = await session.command(command, bridgeArgs, timeoutMs);
  // A picker that is new since the dispatch is one this action opened. Only an action a person
  // makes with the pointer or a key can open one, and the browser reports it a moment late.
  const opens = PICKER_ACTIONS.has(String(actArgs['action']));
  const picker =
    answer.ok && opens
      ? await fileChooserAfter(session.id, pickerBefore, FILE_CHOOSER_WAIT_MS)
      : undefined;
  if (picker === undefined) {
    return answer;
  }
  const next = fileChooserNext(asString(actArgs['ref']) ?? '<ref>');
  const left = { kind: HandoffKind.FILE_CHOOSER, multiple: picker.multiple, next };
  return { ...answer, result: { ...asRecord(answer.result), left } };
}

/** The actions that can open a file picker: a click, a key, or a tap on a control. */
const PICKER_ACTIONS: ReadonlySet<string> = new Set([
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
