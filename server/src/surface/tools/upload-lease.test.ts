/**
 * Leased-tab file uploads bypass the ~576 KiB bridge frame cap (#1556).
 *
 * When a session belongs to `BrowserPool` and exposes native `setInputFiles`, `actCommand`
 * validates the path against the same project/uploadRoots/deny-list rules, asks the page SDK to
 * stamp `UPLOAD_LEASE_TARGET_ATTR` onto the resolved `<input type="file">`, and hands the file
 * straight to Playwright.
 */
import { describe, expect, it, vi } from 'vitest';
import { join, resolve } from 'node:path';
import {
  ActionType,
  AnchorKind,
  FLOW_FILE_VERSION,
  InputMode,
  ReticleCommand,
  ReticleTool,
  UPLOAD_LEASE_TARGET_ARG,
  asRecord,
  type CommandResult,
  type FlowFile,
} from '@reticlehq/core';
import { actCommand } from './act-command.js';
import { withLeaseKeyboard } from './real-input-attempt.js';
import { resolveFlowUploads } from '@/language/flows/fields/flow-upload-resolve.js';
import { forgetHandoffs, watchHandoffs } from '@/portal/pool/lease-page-error.js';
import type { PooledFileChooser, PooledUploadPayload } from '@/portal/pool/pool-contract.js';
import type { BrowserPool } from '@/portal/pool/browser-pool.js';
import type { Session } from '@/portal/session/session.js';
import type { ToolDeps } from './tool-kit.js';
import { LEASE_UPLOAD_MAX_BYTES } from './upload-file.js';

const PROJECT_ROOT = resolve('/fake/project');
const RETICLE_ROOT = join(PROJECT_ROOT, '.reticle');
const FIVE_MB = 5 * 1024 * 1024;

function fakeFs(files: Record<string, { size: number; bytes?: Uint8Array }>): ToolDeps['fs'] {
  const table = new Map<string, { size: number; bytes?: Uint8Array }>(
    Object.entries(files).map(([k, v]) => [resolve(k), v]),
  );
  return {
    exists: (target) => Promise.resolve(table.has(resolve(target))),
    stat: (target) => {
      const entry = table.get(resolve(target));
      if (entry === undefined) {
        return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      }
      return Promise.resolve({ mtimeMs: 0, size: entry.size });
    },
    realpath: (target) => {
      const norm = resolve(target);
      if (norm === PROJECT_ROOT) {
        return Promise.resolve(PROJECT_ROOT);
      }
      if (!table.has(norm)) {
        return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      }
      return Promise.resolve(norm);
    },
    readFile: () => Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
    readFileBytes: (target) => {
      const entry = table.get(resolve(target));
      if (entry?.bytes === undefined) {
        return Promise.reject(new Error('readFileBytes should not run when streaming by path'));
      }
      return Promise.resolve(entry.bytes);
    },
    mkdir: () => Promise.resolve(),
    writeFile: () => Promise.resolve(),
    writeFileBytes: () => Promise.resolve(),
    appendFile: () => Promise.resolve(),
    readdir: () => Promise.resolve([]),
    rm: () => Promise.resolve(),
    rename: () => Promise.resolve(),
    isNotFound: (err) => String(err).includes('ENOENT'),
  };
}

describe('leased-tab large file uploads (#1556)', () => {
  it('uploads a 5 MiB file on a lease by disk path without reading bytes into the bridge', async () => {
    const fixturePath = join(PROJECT_ROOT, 'fixtures', 'demo-5mb.mp4');
    const fs = fakeFs({ [fixturePath]: { size: FIVE_MB } });
    const sentCommands: Record<string, unknown>[] = [];
    const uploaded: { marker: string; files: PooledUploadPayload }[] = [];

    const session = {
      id: 'lease-5mb',
      url: 'http://localhost:5173/upload',
      leaseUpload: true,
      command: (_cmd: string, payload: Record<string, unknown>): Promise<CommandResult> => {
        sentCommands.push(payload);
        return Promise.resolve({
          kind: 'command_result',
          id: 'act',
          ok: true,
          result: {
            ref: 'e7',
            action: ActionType.UPLOAD,
            testid: 'video-dropzone',
            role: 'button',
            name: 'Upload video',
            dispatched: true,
            settled: true,
            effect: { domMutatedWithin: 0 },
          },
        });
      },
    } as unknown as Session;

    const pool: Partial<BrowserPool> = {
      hasFileUpload: (id) => 'lease-5mb' === id,
      nextUploadMarker: () => 'reticle-up-5m',
      uploadLease: (_id, marker, files) => {
        uploaded.push({ marker, files });
        return Promise.resolve(true);
      },
    };

    const deps = {
      fs,
      reticleRoot: RETICLE_ROOT,
      pool: pool as BrowserPool,
      sessions: { resolve: () => session, get: () => session },
    } as unknown as ToolDeps;

    const answer = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e7',
      action: ActionType.UPLOAD,
      args: { path: 'fixtures/demo-5mb.mp4' },
    });

    expect(answer.ok).toBe(true);
    expect(sentCommands).toHaveLength(1);
    const bridgeInner = asRecord(sentCommands[0]?.['args']);
    const marker = bridgeInner[UPLOAD_LEASE_TARGET_ARG];
    expect(typeof marker).toBe('string');
    expect(bridgeInner['content']).toBeUndefined();
    expect(uploaded).toEqual([{ marker: String(marker), files: [resolve(fixturePath)] }]);

    const res = asRecord(answer.result);
    expect(res['testid']).toBe('video-dropzone');
    expect(res['inputMode']).toBe(InputMode.REAL);
    expect(res['settled']).toBe(false);
    expect(res['effect']).toBeUndefined();
  });

  it('delivers a file right at the 50 MiB leased-tab ceiling without hitting the bridge cap', async () => {
    const fixturePath = join(PROJECT_ROOT, 'fixtures', 'exact-50mb.mp4');
    const fs = fakeFs({ [fixturePath]: { size: LEASE_UPLOAD_MAX_BYTES } });
    const uploaded: PooledUploadPayload[] = [];
    const session = {
      id: 'lease-50mb',
      url: 'http://localhost:5173/upload',
      leaseUpload: true,
      command: (): Promise<CommandResult> =>
        Promise.resolve({
          kind: 'command_result',
          id: 'act',
          ok: true,
          result: { ref: 'e8', action: ActionType.UPLOAD, dispatched: true, settled: true },
        }),
    } as unknown as Session;
    const pool: Partial<BrowserPool> = {
      hasFileUpload: () => true,
      nextUploadMarker: () => 'reticle-up-50m',
      uploadLease: (_id, _marker, files) => {
        uploaded.push(files);
        return Promise.resolve(true);
      },
    };
    const deps = {
      fs,
      reticleRoot: RETICLE_ROOT,
      pool: pool as BrowserPool,
      sessions: { resolve: () => session, get: () => session },
    } as unknown as ToolDeps;

    const answer = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e8',
      action: ActionType.UPLOAD,
      args: { path: 'fixtures/exact-50mb.mp4' },
    });

    expect(answer.ok).toBe(true);
    expect(uploaded).toEqual([[resolve(fixturePath)]]);
  });

  it('fills an already-open native file picker with a 5 MiB disk path on a lease', async () => {
    const leaseId = 'lease-picker-5mb';
    const fixturePath = join(PROJECT_ROOT, 'fixtures', 'archive-5mb.zip');
    const fs = fakeFs({ [fixturePath]: { size: FIVE_MB } });
    const chosenPaths: string[][] = [];

    let openPicker: ((chooser: PooledFileChooser) => void) | undefined;
    watchHandoffs({ onFileChooser: (h) => (openPicker = h) }, leaseId, () => 0);
    openPicker?.({
      multiple: false,
      setFiles: () => Promise.reject(new Error('expected setFilePaths, not buffer setFiles')),
      setFilePaths: (paths) => {
        chosenPaths.push([...paths]);
        return Promise.resolve();
      },
    });

    const session = {
      id: leaseId,
      url: 'http://localhost:5173/upload',
      command: vi.fn(),
    } as unknown as Session;
    const deps = {
      fs,
      reticleRoot: RETICLE_ROOT,
      sessions: { resolve: () => session, get: () => session },
    } as unknown as ToolDeps;

    try {
      const answer = await actCommand(deps, session, ReticleCommand.ACT, {
        ref: 'e1',
        action: ActionType.UPLOAD,
        args: { path: 'fixtures/archive-5mb.zip' },
      });
      expect(answer.ok).toBe(true);
      expect(chosenPaths).toEqual([[resolve(fixturePath)]]);
    } finally {
      forgetHandoffs(leaseId);
    }
  });

  it('still enforces the sensitive-file deny-list and lease size ceiling on a lease', async () => {
    const envPath = join(PROJECT_ROOT, '.env.local');
    const tooHugePath = join(PROJECT_ROOT, 'fixtures', 'too-huge.bin');
    const fs = fakeFs({
      [envPath]: { size: 128 },
      [tooHugePath]: { size: LEASE_UPLOAD_MAX_BYTES + 1 },
    });
    const session = { id: 'lease-sec', url: 'http://localhost:5173/' } as unknown as Session;
    const pool: Partial<BrowserPool> = {
      hasFileUpload: () => true,
      uploadLease: vi.fn(() => Promise.resolve(true)),
    };
    const deps = {
      fs,
      reticleRoot: RETICLE_ROOT,
      pool: pool as BrowserPool,
      sessions: { resolve: () => session, get: () => session },
    } as unknown as ToolDeps;

    await expect(
      actCommand(deps, session, ReticleCommand.ACT, {
        ref: 'e1',
        action: ActionType.UPLOAD,
        args: { path: '.env.local' },
      }),
    ).rejects.toThrow(/sensitive-file/);

    await expect(
      actCommand(deps, session, ReticleCommand.ACT, {
        ref: 'e1',
        action: ActionType.UPLOAD,
        args: { path: 'fixtures/too-huge.bin' },
      }),
    ).rejects.toThrow(/exceeds the/);
  });

  it('refuses cleanly without fabricating bytes when a leased page runs an older SDK and the file exceeds the bridge cap', async () => {
    const fixturePath = join(PROJECT_ROOT, 'fixtures', 'large.pdf');
    const fs = fakeFs({ [fixturePath]: { size: FIVE_MB } });
    const uploadLease = vi.fn(() => Promise.resolve(true));

    const session = {
      id: 'lease-old-sdk',
      url: 'http://localhost:5173/',
      leaseUpload: false,
      command: vi.fn(),
    } as unknown as Session;

    const pool: Partial<BrowserPool> = {
      hasFileUpload: () => true,
      uploadLease,
    };
    const deps = {
      fs,
      reticleRoot: RETICLE_ROOT,
      pool: pool as BrowserPool,
      sessions: { resolve: () => session, get: () => session },
    } as unknown as ToolDeps;

    const answer = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.UPLOAD,
      args: { path: 'fixtures/large.pdf' },
    });

    expect(answer.ok).toBe(false);
    expect(answer.error).toContain('Update @reticlehq/browser');
    expect(uploadLease).not.toHaveBeenCalled();
  });

  it('falls back to the base64 bridge path when an older SDK refuses the marker on a small file', async () => {
    const fixturePath = join(PROJECT_ROOT, 'fixtures', 'small.txt');
    const payload = new TextEncoder().encode('hello bridge');
    const fs = fakeFs({ [fixturePath]: { size: payload.byteLength, bytes: payload } });
    const calls: Record<string, unknown>[] = [];

    const session = {
      id: 'lease-old-sdk-small',
      url: 'http://localhost:5173/',
      leaseUpload: false,
      command: (_cmd: string, args: Record<string, unknown>): Promise<CommandResult> => {
        const inner = asRecord(args['args']);
        calls.push(inner);
        return Promise.resolve({
          kind: 'command_result',
          id: 'act',
          ok: true,
          result: { dispatched: true, settled: true },
        });
      },
    } as unknown as Session;

    const pool: Partial<BrowserPool> = {
      hasFileUpload: () => true,
      uploadLease: vi.fn(() => Promise.resolve(true)),
    };
    const deps = {
      fs,
      reticleRoot: RETICLE_ROOT,
      pool: pool as BrowserPool,
      sessions: { resolve: () => session, get: () => session },
    } as unknown as ToolDeps;

    const answer = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e1',
      action: ActionType.UPLOAD,
      args: { path: 'fixtures/small.txt' },
    });

    expect(answer.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.['__base64']).toBe(true);
    expect(Buffer.from(String(calls[0]?.['content']), 'base64').toString()).toBe('hello bridge');
  });

  it('passes a named buffer payload when the caller overrides name or type on a lease', async () => {
    const fixturePath = join(PROJECT_ROOT, 'fixtures', 'raw.bin');
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const fs = fakeFs({ [fixturePath]: { size: bytes.byteLength, bytes } });
    const uploaded: PooledUploadPayload[] = [];

    const session = {
      id: 'lease-named',
      url: 'http://localhost:5173/',
      leaseUpload: true,
      command: (): Promise<CommandResult> =>
        Promise.resolve({
          kind: 'command_result',
          id: 'act',
          ok: true,
          result: { ref: 'e2', action: ActionType.UPLOAD, dispatched: true, settled: true },
        }),
    } as unknown as Session;

    const pool: Partial<BrowserPool> = {
      hasFileUpload: () => true,
      nextUploadMarker: () => 'reticle-up-test',
      uploadLease: (_id, _marker, files) => {
        uploaded.push(files);
        return Promise.resolve(true);
      },
    };
    const deps = {
      fs,
      reticleRoot: RETICLE_ROOT,
      pool: pool as BrowserPool,
      sessions: { resolve: () => session, get: () => session },
    } as unknown as ToolDeps;

    const answer = await actCommand(deps, session, ReticleCommand.ACT, {
      ref: 'e2',
      action: ActionType.UPLOAD,
      args: { path: 'fixtures/raw.bin', name: 'custom.pdf', type: 'application/pdf' },
    });

    expect(answer.ok).toBe(true);
    expect(uploaded).toEqual([
      [{ name: 'custom.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) }],
    ]);
  });

  it('replays a 5 MiB upload step in a saved flow on a leased tab', async () => {
    const fixturePath = join(PROJECT_ROOT, 'fixtures', 'replay-5mb.mp4');
    const fs = fakeFs({ [fixturePath]: { size: FIVE_MB } });
    const uploaded: PooledUploadPayload[] = [];

    const flow: FlowFile = {
      version: FLOW_FILE_VERSION,
      name: 'upload-5mb-flow',
      createdAt: 0,
      steps: [
        {
          tool: ReticleTool.ACT,
          anchor: { kind: AnchorKind.TESTID, value: 'dropzone' },
          action: ActionType.UPLOAD,
          args: { path: 'fixtures/replay-5mb.mp4' },
        },
      ],
    };

    const resolvedFlow = await resolveFlowUploads(
      { fs, reticleRoot: RETICLE_ROOT, leaseUpload: true },
      flow,
    );
    expect(resolvedFlow.steps[0]?.args?.['path']).toBe(resolve(fixturePath));

    const rawSession = {
      id: 'lease-replay-5mb',
      url: 'http://localhost:5173/',
      leaseUpload: true,
      command: (): Promise<CommandResult> =>
        Promise.resolve({
          kind: 'command_result',
          id: 'act',
          ok: true,
          result: { ref: 'e5', action: ActionType.UPLOAD, dispatched: true, settled: true },
        }),
    } as unknown as Session;

    const pool: Partial<BrowserPool> = {
      hasFileUpload: () => true,
      nextUploadMarker: () => 'reticle-up-test',
      uploadLease: (_id, _marker, files) => {
        uploaded.push(files);
        return Promise.resolve(true);
      },
    };
    const deps = {
      fs,
      reticleRoot: RETICLE_ROOT,
      pool: pool as BrowserPool,
      sessions: { resolve: () => rawSession, get: () => rawSession },
    } as unknown as ToolDeps;

    const wrapped = withLeaseKeyboard(deps, rawSession);
    const stepResult = await wrapped.command(ReticleCommand.ACT, {
      ref: 'e5',
      action: ActionType.UPLOAD,
      args: resolvedFlow.steps[0]?.args,
    });

    expect(stepResult.ok).toBe(true);
    expect(uploaded).toEqual([[resolve(fixturePath)]]);
  });
});
