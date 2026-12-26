import { execFileSync, spawn, spawnSync } from 'node:child_process';
import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ActKind, ActRefusal } from '../driver.js';
import type { ActOutcome } from '../driver.js';
import { refusalWords } from '../peer/act-effect.js';
import type { Seen } from '../peer/seen.js';
import { UiRole } from '../ui-node.js';
import type { UiNode } from '../ui-node.js';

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

const NORMAL_WINDOW_REFUSAL =
  'allowOccluded does not click through a normal window of another application';

const ParsedHowSchema = z.object({
  delivery: z.string(),
  quiet: z.number(),
  occluded: z.boolean(),
});

const NormalWindowOverSchema = z.object({
  normalWindowOver: z.boolean(),
});

const ReachResultSchema = z.object({
  reach: z.string(),
  detail: z.string().optional(),
});

const TreeNodeSchema: z.ZodType<TreeNode> = z.lazy(() =>
  z.object({
    role: z.string(),
    title: z.string().optional(),
    children: z.array(TreeNodeSchema).optional(),
  }),
);

interface TreeNode {
  readonly role: string;
  readonly title?: string | undefined;
  readonly children?: readonly TreeNode[] | undefined;
}

const ActResultSchema = z.object({
  refused: z.string().optional(),
  detail: z.string().optional(),
  delivered: z.boolean().optional(),
  reachable: z.boolean().optional(),
  after: TreeNodeSchema.optional(),
});

const TreeAnswerSchema = z.object({
  tree: TreeNodeSchema.optional(),
});

const LinuxActProbeSchema = z.object({
  reachCovered: ReachResultSchema,
  reachHidden: ReachResultSchema,
  actNoOccluded: ActResultSchema,
  clicksAfterNoOccluded: z.number(),
  actOverlay: ActResultSchema,
  clicksAfterOverlay: z.number(),
  actNormal: ActResultSchema,
  clicksAfterNormal: z.number(),
  actUnknownWindow: ActResultSchema,
  clicksAfterUnknownWindow: z.number(),
  actHiddenWithOccluded: ActResultSchema,
  clicksAfterHidden: z.number(),
  shapeEmpty: z.boolean(),
  shapeNone: z.boolean(),
  shapeInside: z.boolean(),
  shapeOutside: z.boolean(),
});

function winFixtureCommand(
  mode: 'target' | 'tool' | 'normal',
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
): string {
  const script = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Name OccConsole -Namespace ReticleTest -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
'@
[ReticleTest.OccConsole]::ShowWindow([ReticleTest.OccConsole]::GetConsoleWindow(), 0) | Out-Null
$form = New-Object System.Windows.Forms.Form
$form.Text = '${title}'
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(${String(x)}, ${String(y)})
$form.Size = New-Object System.Drawing.Size(${String(w)}, ${String(h)})
$form.ShowInTaskbar = $false
if ('${mode}' -eq 'target') {
  $btn = New-Object System.Windows.Forms.Button
  $btn.Text = 'TargetButton'
  $btn.Location = New-Object System.Drawing.Point(40, 40)
  $btn.Size = New-Object System.Drawing.Size(160, 60)
  $btn.Add_Click({ $btn.Text = 'Clicked' })
  $form.Controls.Add($btn)
} elseif ('${mode}' -eq 'tool') {
  $form.FormBorderStyle = 'FixedToolWindow'
  $form.TopMost = $true
} elseif ('${mode}' -eq 'normal') {
  $form.TopMost = $false
}
[System.Windows.Forms.Application]::Run($form)`;
  return Buffer.from(script, 'utf16le').toString('base64');
}

const LINUX_ACT_PROBE = `import importlib.util, json, sys

spec = importlib.util.spec_from_file_location('reticle_atspi', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class FakeEl:
    def __init__(self, role_name, name):
        self._role = role_name
        self._name = name
    def get_role_name(self):
        return self._role
    def get_name(self):
        return self._name

target = FakeEl('push button', 'Save')
cover = FakeEl('label', 'OverlayBanner')
state = {'showing': True, 'top': None, 'clicks': 0}

mod.app_of = lambda pid: object()
mod.windows_of = lambda app: ([object()], 0)
mod.popups_of = lambda el: []
mod.on_screen = lambda el: state['showing']
mod.frame_of = lambda el: [100, 100, 80, 40]
mod.hit_at = lambda el, frame, shown, x, y: cover
mod.find = lambda pid, path: {'el': target}
mod.role_of = lambda el: 'AXButton'
mod.enabled_of = lambda el: True
mod.no_real_input = lambda: None
mod.idle_ms = lambda: 10000
mod.read_app = lambda pid: {'tree': {'role': 'AXApplication', 'children': []}, 'unread': 0}
mod.wait_quiet = lambda pid, budget, quiet: True
mod.click = lambda x, y, times, button, hold_ms: state.__setitem__('clicks', state['clicks'] + 1)
mod.top_window_at = lambda x, y: state['top']

state['showing'] = True
reach_covered = mod.reach(target, 100)

state['showing'] = False
reach_hidden = mod.reach(target, 100)

state['showing'] = True
state['top'] = {'pid': 200, 'window_types': ['_NET_WM_WINDOW_TYPE_UTILITY']}
act_no_occluded = mod.act(['act', '100', '0.0', 'AXButton', 'Save', 'click', '', '500', 'foreground:150'])
clicks_after_no_occluded = state['clicks']

act_overlay = mod.act(['act', '100', '0.0', 'AXButton', 'Save', 'click', '', '500', 'foreground:150:occluded'])
clicks_after_overlay = state['clicks']

state['top'] = {'pid': 200, 'window_types': ['_NET_WM_WINDOW_TYPE_NORMAL']}
act_normal = mod.act(['act', '100', '0.0', 'AXButton', 'Save', 'click', '', '500', 'foreground:150:occluded'])
clicks_after_normal = state['clicks']

state['top'] = None
act_unknown_window = mod.act(['act', '100', '0.0', 'AXButton', 'Save', 'click', '', '500', 'foreground:150:occluded'])
clicks_after_unknown_window = state['clicks']

state['showing'] = False
act_hidden_with_occluded = mod.act(['act', '100', '0.0', 'AXButton', 'Save', 'click', '', '500', 'foreground:150:occluded'])
clicks_after_hidden = state['clicks']

print(json.dumps({
    'reachCovered': reach_covered,
    'reachHidden': reach_hidden,
    'actNoOccluded': act_no_occluded,
    'clicksAfterNoOccluded': clicks_after_no_occluded,
    'actOverlay': act_overlay,
    'clicksAfterOverlay': clicks_after_overlay,
    'actNormal': act_normal,
    'clicksAfterNormal': clicks_after_normal,
    'actUnknownWindow': act_unknown_window,
    'clicksAfterUnknownWindow': clicks_after_unknown_window,
    'actHiddenWithOccluded': act_hidden_with_occluded,
    'clicksAfterHidden': clicks_after_hidden,
    'shapeEmpty': mod.point_in_input_shape(10, 10, []),
    'shapeNone': mod.point_in_input_shape(10, 10, None),
    'shapeInside': mod.point_in_input_shape(10, 10, [(0, 0, 20, 20)]),
    'shapeOutside': mod.point_in_input_shape(50, 50, [(0, 0, 20, 20)]),
}))
`;

function findTitleInTree(
  node: TreeNode,
  title: string,
  prefix: string,
): { readonly path: string; readonly role: string } | undefined {
  if (title === node.title) {
    return { path: prefix, role: node.role };
  }
  const kids = node.children ?? [];
  for (let index = 0; index < kids.length; index += 1) {
    const kid = kids[index];
    if (undefined === kid) {
      continue;
    }
    const next = '' === prefix ? String(index) : `${prefix}.${String(index)}`;
    const found = findTitleInTree(kid, title, next);
    if (undefined !== found) {
      return found;
    }
  }
  return undefined;
}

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

  it(
    'runs act on an occluded window: passes a topmost tool window and refuses a normal window',
    async () => {
      const children: ChildProcess[] = [];

      const launchWindow = (
        mode: 'target' | 'tool' | 'normal',
        x: number,
        y: number,
        w: number,
        h: number,
        title: string,
      ): ChildProcess => {
        const proc = spawn(
          'powershell.exe',
          ['-NoProfile', '-EncodedCommand', winFixtureCommand(mode, x, y, w, h, title)],
          { stdio: 'ignore' },
        );
        children.push(proc);
        return proc;
      };

      const stopChild = (proc: ChildProcess): void => {
        if (null === proc.exitCode && !proc.killed) {
          proc.kill();
        }
      };

      const waitReachNo = async (pid: number, path: string, role: string): Promise<void> => {
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const seen = ReachResultSchema.safeParse(
            await ask(['reach', String(pid), path, role, 'TargetButton']),
          );
          if (seen.success && 'no' === seen.data.reach) {
            return;
          }
          await sleep(200);
        }
        throw new Error('overlay did not cover TargetButton in time');
      };

      try {
        const target = launchWindow('target', 200, 200, 320, 220, 'TargetWin');
        const targetPid = target.pid;
        if (undefined === targetPid) {
          throw new Error('target window did not start');
        }
        let button: { readonly path: string; readonly role: string } | undefined;
        for (let attempt = 0; attempt < 40 && undefined === button; attempt += 1) {
          const parsed = TreeAnswerSchema.safeParse(await ask(['tree', String(targetPid)]));
          if (parsed.success && undefined !== parsed.data.tree) {
            button = findTitleInTree(parsed.data.tree, 'TargetButton', '');
          }
          if (undefined === button) {
            await sleep(250);
          }
        }
        if (undefined === button) {
          throw new Error('TargetButton did not appear in UI Automation tree');
        }

        // Use user-path press: it runs the exact same reach + normal-window check in Invoke-Act
        // without moving the system pointer or racing with person-active idle checks.
        const normalWindow = launchWindow('normal', 180, 180, 380, 280, 'NormalWindow');
        await waitReachNo(targetPid, button.path, button.role);

        const refusedNormal = ActResultSchema.parse(
          await ask([
            'act',
            String(targetPid),
            button.path,
            button.role,
            'TargetButton',
            'press',
            '',
            '1500',
            'user-path:150:occluded',
          ]),
        );
        expect(refusedNormal.refused).toBe(ActRefusal.UNREACHABLE);
        expect(refusedNormal.detail ?? '').toContain(NORMAL_WINDOW_REFUSAL);
        stopChild(normalWindow);
        await sleep(300);

        const toolOverlay = launchWindow('tool', 180, 180, 380, 280, 'ToolOverlay');
        await waitReachNo(targetPid, button.path, button.role);

        const refusedWithoutFlag = ActResultSchema.parse(
          await ask([
            'act',
            String(targetPid),
            button.path,
            button.role,
            'TargetButton',
            'press',
            '',
            '1500',
            'user-path:150',
          ]),
        );
        expect(refusedWithoutFlag.refused).toBe(ActRefusal.UNREACHABLE);
        expect(refusedWithoutFlag.detail ?? '').not.toContain(NORMAL_WINDOW_REFUSAL);

        const allowedWithOverlay = ActResultSchema.parse(
          await ask([
            'act',
            String(targetPid),
            button.path,
            button.role,
            'TargetButton',
            'press',
            '',
            '1500',
            'user-path:150:occluded',
          ]),
        );
        expect(allowedWithOverlay.refused).toBeUndefined();
        expect(allowedWithOverlay.delivered).toBe(true);
        expect(allowedWithOverlay.reachable).toBe(false);
        expect(
          undefined !== allowedWithOverlay.after &&
            undefined !== findTitleInTree(allowedWithOverlay.after, 'Clicked', ''),
        ).toBe(true);
        stopChild(toolOverlay);
      } finally {
        for (const child of children) {
          stopChild(child);
        }
      }
    },
    HELPER_START_TIMEOUT_MS,
  );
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

  it('runs reach and act for covered, hidden, overlay and normal windows, and skips empty ShapeInput', () => {
    if (undefined === PYTHON) {
      throw new Error('Python 3 is not available');
    }
    const raw = execFileSync(PYTHON, ['-c', LINUX_ACT_PROBE, LINUX_HELPER], {
      encoding: 'utf8',
      timeout: HELPER_TIMEOUT_MS,
    });
    const probe = LinuxActProbeSchema.parse(JSON.parse(raw) as unknown);

    // reach() reports 'no' when hit_at finds a cover, and keeps 'unknown' when not showing.
    expect(probe.reachCovered.reach).toBe('no');
    expect(probe.reachHidden.reach).toBe('unknown');

    // Confirm the refusal wording agents receive for each reach outcome.
    const emptyTree: UiNode = {
      role: UiRole.APPLICATION,
      name: 'Fixture',
      states: [],
      children: [],
    };
    const target: Seen = {
      key: '0.0',
      depth: 2,
      parentKey: '0',
      path: [0, 0],
      node: { role: UiRole.BUTTON, name: 'Save', states: [], children: [] },
      visible: true,
      dialog: '',
    };
    const emptyRead = { root: emptyTree, unread: 0, unmapped: [] };
    const baseOutcome: Omit<ActOutcome, 'refused' | 'detail'> = {
      delivered: false,
      reachable: false,
      settled: true,
      before: emptyRead,
      after: emptyRead,
    };
    const coveredWords = refusalWords(
      {
        ...baseOutcome,
        refused: ActRefusal.UNREACHABLE,
        ...(undefined === probe.reachCovered.detail ? {} : { detail: probe.reachCovered.detail }),
      },
      ActKind.CLICK,
      target,
      'e1',
      'Fixture',
    );
    const hiddenWords = refusalWords(
      {
        ...baseOutcome,
        refused: ActRefusal.REACH_UNKNOWN,
        ...(undefined === probe.reachHidden.detail ? {} : { detail: probe.reachHidden.detail }),
      },
      ActKind.CLICK,
      target,
      'e1',
      'Fixture',
    );
    expect(coveredWords).toContain('allowOccluded');
    expect(hiddenWords).toContain('could not tell');
    expect(hiddenWords).not.toContain('allowOccluded');

    // act() refuses covered clicks without occluded, passes overlays, and refuses normal/unknown/hidden.
    expect(probe.actNoOccluded.refused).toBe(ActRefusal.UNREACHABLE);
    expect(probe.clicksAfterNoOccluded).toBe(0);

    expect(probe.actOverlay.refused).toBeUndefined();
    expect(probe.actOverlay.delivered).toBe(true);
    expect(probe.actOverlay.reachable).toBe(false);
    expect(probe.clicksAfterOverlay).toBe(1);

    expect(probe.actNormal.refused).toBe(ActRefusal.UNREACHABLE);
    expect(probe.actNormal.detail ?? '').toContain(NORMAL_WINDOW_REFUSAL);
    expect(probe.clicksAfterNormal).toBe(1);

    expect(probe.actUnknownWindow.refused).toBe(ActRefusal.UNREACHABLE);
    expect(probe.actUnknownWindow.detail ?? '').toContain(NORMAL_WINDOW_REFUSAL);
    expect(probe.clicksAfterUnknownWindow).toBe(1);

    expect(probe.actHiddenWithOccluded.refused).toBe(ActRefusal.REACH_UNKNOWN);
    expect(probe.clicksAfterHidden).toBe(1);

    // ShapeInput filter skips empty input shapes (compositor overlay windows) and out-of-shape points.
    expect(probe.shapeEmpty).toBe(false);
    expect(probe.shapeNone).toBe(true);
    expect(probe.shapeInside).toBe(true);
    expect(probe.shapeOutside).toBe(false);
  });
});
