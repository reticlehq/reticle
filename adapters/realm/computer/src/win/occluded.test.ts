import { execFileSync, spawn, spawnSync } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

const WIN_HELPER = fileURLToPath(new URL('../../native/win/reticle-uia.ps1', import.meta.url));
const LINUX_HELPER = fileURLToPath(new URL('../../native/linux/reticle-atspi.py', import.meta.url));

const DEFAULT_QUIET_MS = 150;
/** PowerShell compiles the helper C# blocks on startup: a generous ceiling under CI load. */
const HELPER_START_TIMEOUT_MS = 120_000;
const HELPER_TIMEOUT_MS = 60_000;
const TARGET_PID = 100;
const OTHER_PID = 200;

const WS_EX_NORMAL = 0x0001_0100;
const WS_EX_TOPMOST = 0x0000_0008;
const WS_EX_TOOLWINDOW = 0x0000_0080;

const ParsedHowSchema = z.object({
  delivery: z.string(),
  quiet: z.number(),
  occluded: z.boolean(),
});

const NormalWindowOverSchema = z.object({
  normalWindowOver: z.boolean(),
});

const HOW_CASES: readonly {
  readonly label: string;
  readonly raw: string;
  readonly expected: {
    readonly delivery: string;
    readonly quiet: number;
    readonly occluded: boolean;
  };
}[] = [
  {
    label: 'delivery only',
    raw: 'foreground',
    expected: { delivery: 'foreground', quiet: DEFAULT_QUIET_MS, occluded: false },
  },
  {
    label: 'delivery and quiet',
    raw: 'foreground:300',
    expected: { delivery: 'foreground', quiet: 300, occluded: false },
  },
  {
    label: 'empty quiet with occluded',
    raw: 'foreground::occluded',
    expected: { delivery: 'foreground', quiet: DEFAULT_QUIET_MS, occluded: true },
  },
  {
    label: 'delivery, quiet and occluded',
    raw: 'foreground:300:occluded',
    expected: { delivery: 'foreground', quiet: 300, occluded: true },
  },
  {
    label: 'zero quiet with occluded',
    raw: 'foreground:0:occluded',
    expected: { delivery: 'foreground', quiet: 0, occluded: true },
  },
  {
    label: 'occluded with pin suffix',
    raw: 'foreground::occluded:pin=12.tab.r',
    expected: { delivery: 'foreground', quiet: DEFAULT_QUIET_MS, occluded: true },
  },
  {
    label: 'empty occluded with pin suffix',
    raw: 'foreground:::pin=12.tab.',
    expected: { delivery: 'foreground', quiet: DEFAULT_QUIET_MS, occluded: false },
  },
  {
    label: 'empty string',
    raw: '',
    expected: { delivery: '', quiet: DEFAULT_QUIET_MS, occluded: false },
  },
  {
    label: 'non-numeric quiet falls back to default',
    raw: 'foreground:abc:occluded',
    expected: { delivery: 'foreground', quiet: DEFAULT_QUIET_MS, occluded: true },
  },
  {
    label: 'negative quiet falls back to default',
    raw: 'foreground:-5:occluded',
    expected: { delivery: 'foreground', quiet: DEFAULT_QUIET_MS, occluded: true },
  },
  {
    label: 'occluded in the quiet slot does not count',
    raw: 'foreground:occluded',
    expected: { delivery: 'foreground', quiet: DEFAULT_QUIET_MS, occluded: false },
  },
  {
    label: 'suffix after occluded does not match',
    raw: 'foreground::occluded2',
    expected: { delivery: 'foreground', quiet: DEFAULT_QUIET_MS, occluded: false },
  },
  {
    label: 'uppercase OCCLUDED does not match',
    raw: 'foreground::OCCLUDED',
    expected: { delivery: 'foreground', quiet: DEFAULT_QUIET_MS, occluded: false },
  },
  {
    label: 'other word in third slot does not match',
    raw: 'foreground::foo',
    expected: { delivery: 'foreground', quiet: DEFAULT_QUIET_MS, occluded: false },
  },
];

const LINUX_OVERLAY_TYPES = [
  '_NET_WM_WINDOW_TYPE_DOCK',
  '_NET_WM_WINDOW_TYPE_UTILITY',
  '_NET_WM_WINDOW_TYPE_TOOLTIP',
  '_NET_WM_WINDOW_TYPE_NOTIFICATION',
  '_NET_WM_WINDOW_TYPE_POPUP_MENU',
  '_NET_WM_WINDOW_TYPE_DROPDOWN_MENU',
  '_NET_WM_WINDOW_TYPE_COMBO',
  '_NET_WM_WINDOW_TYPE_SPLASH',
] as const;

const LINUX_NORMAL_TYPES = ['_NET_WM_WINDOW_TYPE_NORMAL', '_NET_WM_WINDOW_TYPE_DIALOG'] as const;

const STATE_ABOVE = '_NET_WM_STATE_ABOVE';

/** Finds a runnable Python 3 executable and skips Windows Store stub aliases. */
function findPython(): string | undefined {
  for (const candidate of ['python3', 'python']) {
    const check = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
    const output = `${check.stdout ?? ''}${check.stderr ?? ''}`.trim();
    if (0 === check.status && /^Python 3\./.test(output)) {
      return candidate;
    }
  }
  return undefined;
}

const PYTHON = findPython();

interface PendingLine {
  readonly resolve: (line: string) => void;
  readonly reject: (error: Error) => void;
}

class ServingPowerShell {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #waiting: PendingLine[] = [];
  readonly #lines: string[] = [];
  readonly #stderr: string[] = [];
  #closedError: Error | undefined;

  constructor() {
    this.#child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WIN_HELPER, 'serve'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.#child.stderr.setEncoding('utf8');
    this.#child.stderr.on('data', (chunk: string) => {
      this.#stderr.push(chunk);
    });
    const failAll = (reason: string): void => {
      if (undefined !== this.#closedError) {
        return;
      }
      const stderr = this.#stderr.join('').trim();
      const suffix = '' === stderr ? '' : `: ${stderr}`;
      this.#closedError = new Error(`Windows helper exited (${reason})${suffix}`);
      while (this.#waiting.length > 0) {
        const next = this.#waiting.shift();
        if (undefined !== next) {
          next.reject(this.#closedError);
        }
      }
    };
    this.#child.once('error', (error) => {
      failAll(error.message);
    });
    this.#child.once('exit', (code, signal) => {
      failAll(`code=${String(code)} signal=${String(signal)}`);
    });
    const reader = createInterface({ input: this.#child.stdout });
    reader.on('line', (line) => {
      const next = this.#waiting.shift();
      if (undefined !== next) {
        next.resolve(line);
      } else {
        this.#lines.push(line);
      }
    });
  }

  async ask(words: readonly string[]): Promise<unknown> {
    if (undefined !== this.#closedError) {
      throw this.#closedError;
    }
    const linePromise = new Promise<string>((resolve, reject) => {
      const queued = this.#lines.shift();
      if (undefined !== queued) {
        resolve(queued);
      } else {
        this.#waiting.push({ resolve, reject });
      }
    });
    this.#child.stdin.write(`${JSON.stringify(words)}\n`);
    const raw = await linePromise;
    return JSON.parse(raw) as unknown;
  }

  async close(): Promise<void> {
    this.#child.stdin.end();
    if (null !== this.#child.exitCode || this.#child.killed) {
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.#child.kill();
        resolve();
      }, 2_000);
      this.#child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

describe.skipIf('win32' !== process.platform)('Windows helper how and normal-window checks', () => {
  let helper: ServingPowerShell | undefined;

  beforeAll(async () => {
    helper = new ServingPowerShell();
    // Wait for PowerShell and Add-Type compilation to finish before the first test runs.
    await helper.ask(['parse-how', '']);
  }, HELPER_START_TIMEOUT_MS);

  afterAll(async () => {
    if (undefined !== helper) {
      await helper.close();
    }
  });

  const ask = async (words: readonly string[]): Promise<unknown> => {
    if (undefined === helper) {
      throw new Error('Windows helper did not start');
    }
    return helper.ask(words);
  };

  for (const testCase of HOW_CASES) {
    it(
      `parses how: ${testCase.label}`,
      async () => {
        const parsed = ParsedHowSchema.parse(await ask(['parse-how', testCase.raw]));
        expect(parsed).toEqual(testCase.expected);
      },
      HELPER_TIMEOUT_MS,
    );
  }

  const checkWindow = async (
    targetPid: number,
    known: boolean,
    pid: number,
    exStyle: number,
  ): Promise<boolean> => {
    const answer = NormalWindowOverSchema.parse(
      await ask([
        'normal-window-over',
        String(targetPid),
        known ? 'true' : 'false',
        String(pid),
        String(exStyle),
      ]),
    );
    return answer.normalWindowOver;
  };

  it('allows a window of the target process', async () => {
    expect(await checkWindow(TARGET_PID, true, TARGET_PID, WS_EX_NORMAL)).toBe(false);
    expect(await checkWindow(TARGET_PID, true, TARGET_PID, 0)).toBe(false);
  });

  it('allows a topmost or tool window of another process', async () => {
    expect(await checkWindow(TARGET_PID, true, OTHER_PID, WS_EX_TOPMOST)).toBe(false);
    expect(await checkWindow(TARGET_PID, true, OTHER_PID, WS_EX_TOOLWINDOW)).toBe(false);
    expect(await checkWindow(TARGET_PID, true, OTHER_PID, WS_EX_TOPMOST | WS_EX_TOOLWINDOW)).toBe(
      false,
    );
  });

  it('refuses a normal window of another process', async () => {
    expect(await checkWindow(TARGET_PID, true, OTHER_PID, WS_EX_NORMAL)).toBe(true);
    expect(await checkWindow(TARGET_PID, true, OTHER_PID, 0)).toBe(true);
  });

  it('refuses when the top window cannot be read', async () => {
    expect(await checkWindow(TARGET_PID, false, 0, 0)).toBe(true);
    expect(await checkWindow(TARGET_PID, false, TARGET_PID, WS_EX_TOPMOST)).toBe(true);
  });
});

describe.skipIf(undefined === PYTHON)('Linux helper how and normal-window checks', () => {
  const runLinux = (args: readonly string[]): unknown => {
    if (undefined === PYTHON) {
      throw new Error('Python 3 is not available');
    }
    const out = execFileSync(PYTHON, [LINUX_HELPER, ...args], {
      encoding: 'utf8',
      timeout: HELPER_TIMEOUT_MS,
    });
    return JSON.parse(out) as unknown;
  };

  for (const testCase of HOW_CASES) {
    it(`parses how: ${testCase.label}`, () => {
      const parsed = ParsedHowSchema.parse(runLinux(['parse-how', testCase.raw]));
      expect(parsed).toEqual(testCase.expected);
    });
  }

  const checkWindow = (targetPid: number, topWindow: unknown): boolean => {
    const answer = NormalWindowOverSchema.parse(
      runLinux(['normal-window-over', String(targetPid), JSON.stringify(topWindow)]),
    );
    return answer.normalWindowOver;
  };

  it('allows a window of the target process', () => {
    expect(
      checkWindow(TARGET_PID, {
        pid: TARGET_PID,
        window_types: ['_NET_WM_WINDOW_TYPE_NORMAL'],
      }),
    ).toBe(false);
  });

  it('allows floating overlay window types of another process', () => {
    for (const overlayType of LINUX_OVERLAY_TYPES) {
      expect(checkWindow(TARGET_PID, { pid: OTHER_PID, window_types: [overlayType] })).toBe(false);
    }
  });

  it('refuses normal and dialog windows of another process', () => {
    for (const normalType of LINUX_NORMAL_TYPES) {
      expect(checkWindow(TARGET_PID, { pid: OTHER_PID, window_types: [normalType] })).toBe(true);
    }
  });

  it('refuses a normal window of another process even with _NET_WM_STATE_ABOVE', () => {
    expect(
      checkWindow(TARGET_PID, {
        pid: OTHER_PID,
        window_types: ['_NET_WM_WINDOW_TYPE_NORMAL'],
        window_states: [STATE_ABOVE],
      }),
    ).toBe(true);
  });

  it('refuses mixed overlay and normal types', () => {
    expect(
      checkWindow(TARGET_PID, {
        pid: OTHER_PID,
        window_types: ['_NET_WM_WINDOW_TYPE_UTILITY', '_NET_WM_WINDOW_TYPE_NORMAL'],
      }),
    ).toBe(true);
  });

  it('refuses when the window type is missing, unrecognized or unknown', () => {
    expect(checkWindow(TARGET_PID, { pid: OTHER_PID, window_types: [] })).toBe(true);
    expect(
      checkWindow(TARGET_PID, {
        pid: OTHER_PID,
        window_types: ['_NET_WM_WINDOW_TYPE_TOOLBAR'],
      }),
    ).toBe(true);
    expect(
      checkWindow(TARGET_PID, {
        pid: OTHER_PID,
        window_types: ['_NET_WM_WINDOW_TYPE_DESKTOP'],
      }),
    ).toBe(true);
    expect(checkWindow(TARGET_PID, null)).toBe(true);
  });
});
