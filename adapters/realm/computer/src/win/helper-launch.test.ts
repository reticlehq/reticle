import { chmodSync, mkdirSync, mkdtempSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  helperLaunch,
  makeRunnable,
  mustBuild,
  panelMissingMessage,
  panelProgram,
} from './helper-launch.js';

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

// npm writes each file with the time it wrote it. The shipped reticle-ax looked older than its
// source by a few milliseconds, so the realm built it again with swiftc: 5 seconds on each new
// install, and on a Mac with no Swift compiler the realm did not start at all.
describe('when a Mac program is built from its source', () => {
  const pair = (where: string, programAge: number) => {
    const dir = join(mkdtempSync(join(tmpdir(), 'reticle-build-')), where);
    mkdirSync(join(dir, 'build'), { recursive: true });
    const source = join(dir, 'reticle-ax.swift');
    const program = join(dir, 'build', 'reticle-ax');
    writeFileSync(source, '');
    writeFileSync(program, '');
    const now = Date.now() / 1000;
    utimesSync(source, now, now);
    utimesSync(program, now - programAge, now - programAge);
    return { program, source };
  };

  it('uses the shipped program of an installed package, also when it looks older than its source', () => {
    const { program, source } = pair(
      join('node_modules', '@reticlehq', 'computer', 'native', 'mac'),
      1,
    );
    expect(mustBuild(program, source)).toBe(false);
  });

  it('builds again in a checkout when the source is newer than the program', () => {
    const { program, source } = pair(join('adapters', 'realm', 'computer', 'native', 'mac'), 1);
    expect(mustBuild(program, source)).toBe(true);
  });

  it('builds when the program is not there', () => {
    expect(mustBuild(join(tmpdir(), 'reticle-no-such-program'), join(tmpdir(), 'x.swift'))).toBe(
      true,
    );
  });
});

describe('the control panel program on Windows and Linux', () => {
  const only = (file: string) => (f: string) => f === file;

  it('takes the packaged program for this system, then the one a checkout built', () => {
    expect(
      panelProgram(
        'linux',
        'x64',
        '/n',
        only(join('/n', 'panel', 'build', 'reticle-panel-linux-x64')),
      ),
    ).toBe(join('/n', 'panel', 'build', 'reticle-panel-linux-x64'));
    expect(
      panelProgram(
        'win32',
        'x64',
        '/n',
        only(join('/n', 'panel', 'target', 'release', 'reticle-panel.exe')),
      ),
    ).toBe(join('/n', 'panel', 'target', 'release', 'reticle-panel.exe'));
  });

  it('has none when no program is there, or on macOS, which runs reticle-hud', () => {
    expect(panelProgram('linux', 'arm64', '/n', () => false)).toBeUndefined();
    expect(panelProgram('darwin', 'arm64', '/n', () => true)).toBeUndefined();
  });
});

describe('a control panel that did not start', () => {
  it('says so, and on Linux names the library to install', () => {
    expect(panelMissingMessage('linux')).toMatch(/WebKitGTK.*libwebkit2gtk-4\.1-0/);
    expect(panelMissingMessage('win32')).toBe(
      'The control panel did not start. The page shows the run.',
    );
  });
});
