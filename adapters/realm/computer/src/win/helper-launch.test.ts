import { chmodSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { helperLaunch, makeRunnable } from './helper-launch.js';

// The realm ran only on macOS: every path to the helper was the Swift program.
describe('the helper for each operating system', () => {
  it('is the Swift program on macOS and the UI Automation script in PowerShell on Windows', () => {
    expect(helperLaunch('darwin', '/n')).toEqual({
      file: join('/n', 'mac', 'build', 'reticle-ax'),
      prefix: [],
    });
    const windows = helperLaunch('win32', '/n');
    expect(windows?.file).toBe('powershell.exe');
    expect(windows?.prefix.slice(-2)).toEqual(['-File', join('/n', 'win', 'reticle-uia.ps1')]);
    expect(windows?.prefix).toContain('Bypass');
  });

  it('is the AT-SPI script in Python on Linux', () => {
    expect(helperLaunch('linux', '/n')).toEqual({
      file: 'python3',
      prefix: [join('/n', 'linux', 'reticle-atspi.py')],
    });
  });

  it('is none on an operating system with no helper', () => {
    expect(helperLaunch('freebsd', '/n')).toBeUndefined();
  });
});

// The package on npm held reticle-ax and reticle-hud with mode 0644: pnpm keeps the execute bit only for
// `bin` files. On a Mac the realm could not start its helper (EACCES).
describe('a Mac program from the package', () => {
  // Windows has no execute bit, and the Mac programs never run there.
  it.skipIf('win32' === process.platform)(
    'can run after makeRunnable, when the package lost its execute bit',
    () => {
      const file = join(mkdtempSync(join(tmpdir(), 'reticle-run-')), 'reticle-ax');
      writeFileSync(file, '#!/bin/sh\n');
      chmodSync(file, 0o644);
      expect(makeRunnable(file)).toBe(true);
      expect(statSync(file).mode & 0o111).toBe(0o111);
    },
  );

  it('is not runnable when the file is not there', () => {
    expect(makeRunnable(join(tmpdir(), 'reticle-no-such-program'))).toBe(false);
  });
});
