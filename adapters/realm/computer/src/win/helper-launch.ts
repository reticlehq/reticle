/**
 * How to start the helper on each operating system. macOS runs `reticle-ax`, built from Swift.
 * Windows runs `reticle-uia.ps1` in PowerShell, which reads UI Automation and answers in the same
 * shape, so the same driver (`MacDriver`) and the same reader work on both. Linux runs
 * `reticle-atspi.py` in Python, which reads AT-SPI, the accessibility bus of the Linux desktop.
 */
import { accessSync, chmodSync, constants, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface HelperLaunch {
  /** The program to start. */
  file: string;
  /** The words before the command: the script, for PowerShell. */
  prefix: readonly string[];
}

export const WINDOWS_HELPER_SCRIPT = 'reticle-uia.ps1';
const POWERSHELL = 'powershell.exe';
export const LINUX_HELPER_SCRIPT = 'reticle-atspi.py';
const PYTHON = 'python3';

/** The helper for `platform` (a value of `process.platform`), or undefined when there is none. */
export function helperLaunch(platform: string, nativeDir: string): HelperLaunch | undefined {
  if ('darwin' === platform) {
    return { file: join(nativeDir, 'mac', 'build', 'reticle-ax'), prefix: [] };
  }
  if ('win32' === platform) {
    return {
      file: POWERSHELL,
      prefix: [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(nativeDir, 'win', WINDOWS_HELPER_SCRIPT),
      ],
    };
  }
  if ('linux' === platform) {
    return { file: PYTHON, prefix: [join(nativeDir, 'linux', LINUX_HELPER_SCRIPT)] };
  }
  return undefined;
}

/**
 * Gives a program the execute bit when it has none, and says if it can run. The published package
 * loses the bit: pnpm keeps it only for the files in `bin`. False when the file is not there, or
 * when this user cannot change it.
 */
export function makeRunnable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    // Not runnable yet: give it the bit below.
  }
  try {
    chmodSync(file, 0o755);
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const INSTALLED = /[\\/]node_modules[\\/]/;

/**
 * True when a Mac program must be built from its Swift source. In a checkout, a program older than
 * its source is built again: a program from before an update would answer in the old way. In an
 * installed package the source does not change, and npm writes each file with the time it wrote
 * it, so the shipped program can look older than its source. There the shipped program is used.
 */
export function mustBuild(program: string, source: string): boolean {
  if (!existsSync(program)) {
    return true;
  }
  if (INSTALLED.test(program)) {
    return false;
  }
  return statSync(program).mtimeMs < statSync(source).mtimeMs;
}

/** The control panel program on Windows and Linux: a Tauri shell around the panel page. */
export const PANEL_PROGRAM = 'reticle-panel';

/**
 * The control panel program for `platform` and `arch`, or undefined when there is none here. The
 * published package holds one program for each system it was built on, named for that system. A
 * checkout holds the one that `cargo build --release` made in `native/panel`. macOS runs
 * `reticle-hud` instead, which the caller builds from Swift.
 */
export function panelProgram(
  platform: string,
  arch: string,
  nativeDir: string,
  exists: (file: string) => boolean = existsSync,
): string | undefined {
  if ('win32' !== platform && 'linux' !== platform) {
    return undefined;
  }
  const ext = 'win32' === platform ? '.exe' : '';
  const packaged = join(nativeDir, 'panel', 'build', `${PANEL_PROGRAM}-${platform}-${arch}${ext}`);
  const built = join(nativeDir, 'panel', 'target', 'release', `${PANEL_PROGRAM}${ext}`);
  return [packaged, built].find((file) => exists(file));
}

/** What to say when the control panel program did not start, with the fix for this system. */
export function panelMissingMessage(platform: string): string {
  const why =
    'linux' === platform
      ? ' On Linux it needs WebKitGTK 4.1: install libwebkit2gtk-4.1-0 (Debian, Ubuntu) or webkit2gtk4.1 (Fedora).'
      : '';
  return `The control panel did not start.${why} The page shows the run.`;
}
