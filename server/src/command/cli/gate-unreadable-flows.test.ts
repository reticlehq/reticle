/**
 * A saved flow file that this CLI cannot read (a newer format version, or a file with an invalid
 * name) is skipped rather than failing the whole gate or reading as `deletedCoverage`. It is named
 * in `unreadableFlows` with the reason and how to repair it.
 */

import { removeTempDir } from '@/machine/temp-dir.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActionType, QueryBy, ReticleDir } from '@reticlehq/core';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { FlowStore } from '@/language/flows/flows.js';
import { AssertionTiersStore } from '@/language/flows/stores/assertion-tiers-store.js';
import { RunStore } from '@/judgement/runs/artifact/run-store.js';
import { handleGate } from './cli-flow-commands.js';

describe('handleGate when a saved flow cannot be read', () => {
  let dir: string;
  let root: string;
  let stderr: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reticle-gate-unreadable-'));
    root = join(dir, ReticleDir.ROOT);
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    stderr = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    process.exitCode = undefined;

    const store = new FlowStore(createNodeFileSystem(), root, { now: () => 1 });
    await store.save({
      name: 'readable',
      version: 1,
      steps: [
        {
          tool: 'reticle_act',
          stable: true,
          args: { by: QueryBy.TESTID, value: 'a', action: ActionType.CLICK, args: {} },
        },
      ],
    });
    await mkdir(join(root, 'flows'), { recursive: true });
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'App.tsx'), 'export const App = () => null;\n');
    await writeFile(join(dir, 'README.md'), 'hi\n');
    await writeFile(join(root, 'flows', 'newer.json'), JSON.stringify({ version: 99 }));
    // `newer` passed before while covering the changed file: what made it read as deleted.
    vi.spyOn(AssertionTiersStore.prototype, 'load').mockResolvedValue({
      newer: { sources: ['src/App.tsx'], steps: [] },
    });
    vi.spyOn(RunStore.prototype, 'passingFlowTimes').mockResolvedValue(
      new Map([['readable', Date.now() + 60_000]]),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    await removeTempDir(dir);
  });

  const gateJson = (): Record<string, unknown> => {
    const line = stderr.map((s) => s.trim()).find((s) => s.includes('"event":"reticle_gate"'));
    expect(line).toBeDefined();
    return JSON.parse(line ?? '{}') as Record<string, unknown>;
  };

  it('names it with the parse error, not as deleted coverage, and skips it', async () => {
    await handleGate(['src/App.tsx'], undefined);
    const json = gateJson();
    expect(json).not.toHaveProperty('deletedCoverage');
    expect(json).toMatchObject({
      pass: true,
      unreadableFlows: [{ flow: 'newer' }],
    });
    expect(process.exitCode).toBeUndefined();
    const named = JSON.stringify(json['unreadableFlows']);
    expect(named).toContain('version 99');
    expect(named).toContain('reticle update');
  });

  it('passes when the changed files touch no readable flow, naming the unreadable file', async () => {
    await handleGate(['README.md'], undefined);
    expect(gateJson()).toMatchObject({ pass: true, unreadableFlows: [{ flow: 'newer' }] });
    expect(process.exitCode).toBeUndefined();
  });

  it('skips a flow with an invalid name, states the allowed form, and passes', async () => {
    const longName = `${'a'.repeat(65)}`;
    await writeFile(join(root, 'flows', `${longName}.json`), JSON.stringify({ version: 1 }));
    await handleGate(['README.md'], undefined);
    const json = gateJson();
    expect(json['pass']).toBe(true);
    expect(process.exitCode).toBeUndefined();
    const unreadable = json['unreadableFlows'] as Array<{ flow: string; error: string }>;
    const bad = unreadable.find((entry) => entry.flow === longName);
    expect(bad).toBeDefined();
    expect(bad?.error).toContain(
      'letters, digits, - and _, up to 64 characters for each / segment',
    );
    expect(bad?.error).toContain('Rename or remove');
  });
});
