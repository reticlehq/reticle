/**
 * A click that opens a new window or starts a download on a lease says so in `left`.
 *
 * A download is saved into the project's `.reticle/downloads/`, so a later step can read the file:
 * the browser's own copy is deleted when the lease closes.
 */
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ActionType, HandoffKind, ReticleCommand, ReticleDir } from '@reticlehq/core';
import type { CommandResult } from '@reticlehq/core';
import { actCommand, tryRealInput } from './act-command.js';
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

/**
 * Driven on a real site: a download link and a link that opens a new window both said nothing in
 * the click's answer. The browser reports either one only after a round trip to the server, which
 * is longer than the short wait after a click. A click on a link now waits longer, and stops as
 * soon as the page itself goes to another address.
 */
describe('what a click on a link opened, on a site that answers slowly', () => {
  function slowLease(
    id: string,
    onClick: (on: {
      download: (name: string) => void;
      popup: (url: string) => void;
      navigated: () => void;
    }) => void,
  ): { session: Session; deps: ToolDeps } {
    let downloadOf: ((d: PooledDownload) => void) | undefined;
    let popupOf: ((p: PooledPopup) => void) | undefined;
    let navigatedOf: (() => void) | undefined;
    forgetHandoffs(id);
    watchHandoffs(
      {
        onDownload: (h) => (downloadOf = h),
        onPopup: (h) => (popupOf = h),
        onNavigated: (h) => (navigatedOf = h),
      },
      id,
      () => 0,
    );
    const session = {
      id,
      url: 'https://app.example.com/files',
      elapsed: () => 0,
      command: (): Promise<CommandResult> => {
        onClick({
          download: (name) =>
            downloadOf?.({ suggestedFilename: () => name, saveAs: () => Promise.resolve() }),
          popup: (url) => popupOf?.({ url: () => Promise.resolve(url) }),
          navigated: () => navigatedOf?.(),
        });
        const result = { role: 'link', dispatched: true };
        return Promise.resolve({ kind: 'command_result', id: 'c', ok: true, result });
      },
    } as unknown as Session;
    const deps = {
      fs: createNodeFileSystem(),
      reticleRoot: root,
      sessions: { resolve: () => session, get: () => session },
    } as unknown as ToolDeps;
    return { session, deps };
  }

  it('names a download that starts a moment after the answer', async () => {
    const { session, deps } = slowLease('lease-slow-download', ({ download }) => {
      setTimeout(() => download('report.csv'), 400);
    });
    const answer = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.CLICK,
    });
    expect(answer.result).toMatchObject({
      left: { kind: HandoffKind.DOWNLOAD, name: 'report.csv' },
    });
  });

  it('names a new window that opens a moment after the answer', async () => {
    const { session, deps } = slowLease('lease-slow-popup', ({ popup }) => {
      setTimeout(() => popup('https://app.example.com/new'), 400);
    });
    const answer = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.CLICK,
    });
    expect(answer.result).toMatchObject({ left: { kind: HandoffKind.POPUP, sameSite: true } });
  });

  it('answers when the page goes to another address, without the whole wait', async () => {
    vi.useFakeTimers();
    try {
      const { session, deps } = slowLease('lease-link-nav', ({ navigated }) => {
        setTimeout(navigated, 50);
      });
      let answered = false;
      const pending = actCommand(deps, session, ReticleCommand.ACT, {
        ref: 'e1',
        action: ActionType.CLICK,
      }).then((answer) => {
        answered = true;
        return answer;
      });
      // Less than the short wait after any click: only the navigation can end the wait here.
      await vi.advanceTimersByTimeAsync(100);
      expect(answered).toBe(true);
      expect((await pending).result).not.toHaveProperty('left');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says that an earlier action opened what the next answer reports', async () => {
    let later: ((name: string) => void) | undefined;
    const { session, deps } = slowLease('lease-earlier-words', ({ download }) => {
      later = download;
    });
    await actCommand(deps, session, ReticleCommand.ACT, { ref: 'e1', action: ActionType.FOCUS });
    later?.('late.csv');
    const next = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e2',
      action: ActionType.FOCUS,
    });
    const earlier = (next.result as { openedEarlier?: { next: string } }).openedEarlier;
    expect(earlier?.next).toMatch(/^An earlier action downloaded a file/);
  });
});

/**
 * A key pressed on a lease goes through the page's real keyboard, which returned before anything
 * was reported: Enter on a download link said nothing at all.
 */
describe('what a real key press opened on a lease', () => {
  it('names the download in the press answer', async () => {
    const id = 'lease-press-download';
    let downloadOf: ((d: PooledDownload) => void) | undefined;
    forgetHandoffs(id);
    watchHandoffs({ onDownload: (h) => (downloadOf = h) }, id, () => 0);
    const session = {
      id,
      url: 'https://app.example.com/files',
      runtime: undefined,
      elapsed: () => 0,
    } as unknown as Session;
    const deps = {
      fs: createNodeFileSystem(),
      reticleRoot: root,
      sessions: { resolve: () => session, get: () => session },
      pool: {
        hasKeyboard: () => true,
        pressLease: () => {
          downloadOf?.({ suggestedFilename: () => 'k.csv', saveAs: () => Promise.resolve() });
          return Promise.resolve({ performed: true });
        },
      },
    } as unknown as ToolDeps;
    const real = await tryRealInput(deps, session, '', ActionType.PRESS, {
      args: { key: 'Enter' },
    });
    expect(real.result).toMatchObject({ left: { kind: HandoffKind.DOWNLOAD, name: 'k.csv' } });
  });
});

/**
 * Many apps use a link that only runs code (`href="#"`). It neither navigates nor opens anything,
 * so a long wait after it would be paid on every click. The link is read after the short wait, and
 * only a link that can open something waits longer.
 */
describe('a click on a link that only runs code', () => {
  it('answers after the short wait', async () => {
    vi.useFakeTimers();
    try {
      const id = 'lease-hash-link';
      forgetHandoffs(id);
      watchHandoffs({ onDownload: () => undefined, onNavigated: () => undefined }, id, () => 0);
      const session = {
        id,
        url: 'https://app.example.com/board',
        elapsed: () => 0,
        command: (command: string): Promise<CommandResult> => {
          const result =
            ReticleCommand.MATCH === command
              ? { elements: [{ ref: 'e1', attrs: { href: '#' } }] }
              : { role: 'link', dispatched: true };
          return Promise.resolve({ kind: 'command_result', id: 'c', ok: true, result });
        },
      } as unknown as Session;
      const deps = {
        fs: createNodeFileSystem(),
        reticleRoot: root,
        sessions: { resolve: () => session, get: () => session },
      } as unknown as ToolDeps;
      let answered = false;
      void actCommand(deps, session, ReticleCommand.ACT, {
        ref: 'e1',
        action: ActionType.CLICK,
      }).then(() => {
        answered = true;
      });
      // Past the short wait, and far less than the long one.
      await vi.advanceTimersByTimeAsync(400);
      expect(answered).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
