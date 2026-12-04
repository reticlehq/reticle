/**
 * A click that opens a new window or starts a download on a lease says so in `left`.
 *
 * A download is saved into the project's `.reticle/downloads/`, so a later step can read the file:
 * the browser's own copy is deleted when the lease closes.
 */
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ActionType, HandoffKind, ReticleCommand, ReticleDir } from '@reticlehq/core';
import type { CommandResult } from '@reticlehq/core';
import { actCommand } from './act-command.js';
import { forgetHandoffs, watchHandoffs } from '@/portal/pool/lease-page-error.js';
import type { PooledDownload, PooledPopup } from '@/portal/pool/pool-contract.js';
import type { Session } from '@/portal/session/session.js';
import type { ToolDeps } from './tool-kit.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';

const root = join(mkdtempSync(join(tmpdir(), 'reticle-left-')), '.reticle');

function lease(
  id: string,
  onClick: (popup: (url: string) => void, download: (name: string) => void) => void,
): {
  session: Session;
  deps: ToolDeps;
} {
  let popupOf: ((p: PooledPopup) => void) | undefined;
  let downloadOf: ((d: PooledDownload) => void) | undefined;
  forgetHandoffs(id);
  watchHandoffs(
    { onPopup: (h) => (popupOf = h), onDownload: (h) => (downloadOf = h) },
    id,
    () => 0,
  );
  const session = {
    id,
    url: 'https://app.example.com/reports',
    elapsed: () => 0,
    command: (): Promise<CommandResult> => {
      onClick(
        (url) => popupOf?.({ url: () => Promise.resolve(url) }),
        (name) =>
          downloadOf?.({
            suggestedFilename: () => name,
            saveAs: async (path) => {
              const fs = createNodeFileSystem();
              await fs.mkdir(join(path, '..'));
              await fs.writeFile(path, 'a,b\n1,2\n');
            },
          }),
      );
      return Promise.resolve({ kind: 'command_result', id: 'c', ok: true, result: {} });
    },
  } as unknown as Session;
  const deps = {
    fs: createNodeFileSystem(),
    reticleRoot: root,
    sessions: { resolve: () => session, get: () => session },
  } as unknown as ToolDeps;
  return { session, deps };
}

describe('what a click opened outside the page', () => {
  it('names a new window of another site, and says it is not read', async () => {
    const { session, deps } = lease('lease-popup', (popup) =>
      popup('https://accounts.example.org/signin'),
    );
    const answer = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.CLICK,
    });
    expect(answer.result).toMatchObject({
      left: {
        kind: HandoffKind.POPUP,
        url: 'https://accounts.example.org/signin',
        sameSite: false,
      },
    });
  });

  it('saves a download into the project, and gives its path', async () => {
    const { session, deps } = lease('lease-download', (_popup, download) => download('report.csv'));
    const answer = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.CLICK,
    });
    const left = (answer.result as { left?: { kind: string; path: string; name: string } }).left;
    expect(left?.kind).toBe(HandoffKind.DOWNLOAD);
    expect(left?.name).toBe('report.csv');
    expect(left?.path).toBe(join(root, ReticleDir.DOWNLOADS_SUBDIR, 'report.csv'));
    expect(readdirSync(join(root, ReticleDir.DOWNLOADS_SUBDIR))).toContain('report.csv');
  });

  // Driven on a lease: a sign-in window of another site came after the click's answer (the browser
  // reports a popup only once its first page loaded), and nothing ever said it opened.
  it('reports on the next action what opened after the previous answer', async () => {
    let later: ((url: string) => void) | undefined;
    const { session, deps } = lease('lease-late-popup', (popup) => {
      later = popup;
    });
    const first = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.CLICK,
    });
    expect(first.result).not.toHaveProperty('left');
    later?.('https://accounts.example.org/signin');
    const next = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e2',
      action: ActionType.FOCUS,
    });
    expect(next.result).toMatchObject({
      openedEarlier: { kind: HandoffKind.POPUP, url: 'https://accounts.example.org/signin' },
    });
    const third = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e2',
      action: ActionType.FOCUS,
    });
    expect(third.result).not.toHaveProperty('openedEarlier');
  });
});
