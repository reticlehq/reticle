/**
 * A click that opens a file picker on a lease says so, and `upload` with no ref fills the picker.
 *
 * Before, the click answered as if nothing happened (headless Chromium drops a picker nobody
 * listens to), and the agent had no way to give the picker a file.
 */
import { describe, expect, it } from 'vitest';
import { ActionType, HandoffKind, ReticleCommand } from '@reticlehq/core';
import type { CommandResult } from '@reticlehq/core';
import { actCommand } from './act-command.js';
import { forgetHandoffs, watchHandoffs } from '@/portal/pool/lease-page-error.js';
import type { PooledFileChooser } from '@/portal/pool/pool-contract.js';
import type { Session } from '@/portal/session/session.js';
import type { ToolDeps } from './tool-kit.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';

const LEASE = 'lease-handoff-1';

function leaseWithPicker(): {
  session: Session;
  filled: { name: string; mimeType: string; buffer: Buffer }[];
  sent: string[];
} {
  let clock = 0;
  let open: ((chooser: PooledFileChooser) => void) | undefined;
  const filled: { name: string; mimeType: string; buffer: Buffer }[] = [];
  const sent: string[] = [];
  watchHandoffs({ onFileChooser: (h) => (open = h) }, LEASE, () => clock);
  const session = {
    id: LEASE,
    url: 'http://localhost:5173/',
    elapsed: () => clock,
    command: (_name: string, args: Record<string, unknown>): Promise<CommandResult> => {
      sent.push(String(args['action']));
      clock += 10;
      // The click opens the picker while it runs.
      open?.({
        multiple: false,
        setFiles: (files) => {
          filled.push(...files);
          return Promise.resolve();
        },
      });
      return Promise.resolve({
        kind: 'command_result',
        id: 'c',
        ok: true,
        result: { ref: 'e1', action: args['action'], dispatched: true, settled: true },
      });
    },
  } as unknown as Session;
  return { session, filled, sent };
}

const depsFor = (session: Session): ToolDeps =>
  ({
    fs: createNodeFileSystem(),
    reticleRoot: '/tmp/reticle-handoff/.reticle',
    sessions: { resolve: () => session, get: () => session },
  }) as unknown as ToolDeps;

describe('a click that opens a file picker on a lease', () => {
  it('answers with the picker, and what to do next', async () => {
    forgetHandoffs(LEASE);
    const { session } = leaseWithPicker();
    const answer = await actCommand(depsFor(session), session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.CLICK,
    });
    expect(answer.result).toMatchObject({
      left: { kind: HandoffKind.FILE_CHOOSER, multiple: false },
    });
    // The next step names the ref that was clicked: the tools refuse an upload with no ref.
    expect(JSON.stringify(answer.result)).toContain('ref: \\"e1\\", action: \\"upload\\"');
  });

  it('fills the open picker on an upload, and sends nothing to the page', async () => {
    forgetHandoffs(LEASE);
    const { session, filled, sent } = leaseWithPicker();
    await actCommand(depsFor(session), session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.CLICK,
    });
    // The tools take no action without a ref, so the upload names the element that was clicked.
    const answer = await actCommand(depsFor(session), session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.UPLOAD,
      args: { name: 'notes.txt', content: 'hello', type: 'text/plain' },
    });
    expect(answer.ok).toBe(true);
    expect(filled).toHaveLength(1);
    expect(filled[0]?.name).toBe('notes.txt');
    expect(filled[0]?.buffer.toString('utf8')).toBe('hello');
    expect(sent).toEqual([ActionType.CLICK]);
  });

  it('says nothing about a picker when the action opened none', async () => {
    forgetHandoffs(LEASE);
    const session = {
      id: 'lease-no-picker',
      elapsed: () => 0,
      command: () =>
        Promise.resolve({
          kind: 'command_result',
          id: 'c',
          ok: true,
          result: { dispatched: true },
        }),
    } as unknown as Session;
    const answer = await actCommand(depsFor(session), session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.CLICK,
    });
    expect(answer.result).not.toHaveProperty('left');
  });

  // Driven on a lease: the browser reported the picker a moment after the click answered, so the
  // first click said nothing about it. The act waits a short, bounded time for a picker.
  it('sees a picker that the browser reports just after the click answers', async () => {
    forgetHandoffs('lease-late');
    let open: ((chooser: PooledFileChooser) => void) | undefined;
    watchHandoffs({ onFileChooser: (h) => (open = h) }, 'lease-late', () => 0);
    const session = {
      id: 'lease-late',
      elapsed: () => 0,
      command: (): Promise<CommandResult> => {
        setTimeout(() => open?.({ multiple: true, setFiles: () => Promise.resolve() }), 0);
        return Promise.resolve({ kind: 'command_result', id: 'c', ok: true, result: {} });
      },
    } as unknown as Session;
    const answer = await actCommand(depsFor(session), session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.CLICK,
    });
    expect(answer.result).toMatchObject({
      left: { kind: HandoffKind.FILE_CHOOSER, multiple: true },
    });
  });
});
