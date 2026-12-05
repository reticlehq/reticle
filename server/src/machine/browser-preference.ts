/**
 * The browser the engine may launch for its own tabs, in place of Playwright's own build.
 *
 * Only the system default browser, when it is Chromium-family, does NOT run now, and is not one
 * that refuses automation (Dia, Arc). `launch-chromium.ts` falls back to an installed Chrome or
 * Edge, then Playwright's own Chromium. Only Chromium-family browsers are here: Playwright drives
 * Safari and Firefox through other engines.
 *
 * A browser that runs now is never launched again. The founder, 2026-12-05: "Why does a new Dia
 * browser always spin up when a Dia browser is already there? This is a bug." A copy with its own
 * profile appeared next to the person's, and a Dia copy closed during setup or refused every
 * click. The person's open browser is used by the computer realm, in the task's own pinned tab.
 *
 * The OS probes need no permission: `ps` and the LaunchServices preferences on macOS, `ps` and
 * `xdg-settings` on Linux, `tasklist` and the registry on Windows. A probe that fails reads as
 * "nothing found", so the launch falls through to the next step.
 */
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Why the engine chose a browser in place of Playwright's own build. */
export const BrowserSource = {
  /** It is the system default browser, and it does not run now. */
  DEFAULT: 'default',
} as const;

/** Browsers the engine never launches: they do not run under automation (seen with Dia). */
const NEVER_LAUNCHED: ReadonlySet<string> = new Set(['Dia', 'Arc']);
export type BrowserSource = (typeof BrowserSource)[keyof typeof BrowserSource];

/** What the OS says: the executables that run now, and the id of the default browser. */
export interface BrowserFacts {
  /** macOS and Linux: executable paths. Windows: image names, such as `chrome.exe`. */
  running: string[];
  /** macOS: a bundle id. Linux: a `.desktop` id. Windows: the `https` ProgId. */
  defaultId: string | undefined;
}

export interface PreferredBrowser {
  label: string;
  executablePath: string;
  source: BrowserSource;
}

interface ChromiumFamilyBrowser {
  label: string;
  /** The executable inside the app bundle, from the `.app` name on. */
  darwin?: { bundleId: string; exe: string };
  linux?: { desktopIds: string[]; paths: string[] };
  /** `rel` is under each Windows install root (`WIN_ROOTS`). */
  win32?: { progIds: string[]; image: string; rel: string };
}

/** The Chromium-family browsers the engine knows. */
const CHROMIUM_FAMILY: readonly ChromiumFamilyBrowser[] = [
  {
    label: 'Dia',
    darwin: { bundleId: 'company.thebrowser.dia', exe: 'Dia.app/Contents/MacOS/Dia' },
  },
  {
    label: 'Google Chrome',
    darwin: {
      bundleId: 'com.google.chrome',
      exe: 'Google Chrome.app/Contents/MacOS/Google Chrome',
    },
    linux: {
      desktopIds: ['google-chrome.desktop'],
      paths: ['/opt/google/chrome/chrome'],
    },
    win32: {
      progIds: ['ChromeHTML'],
      image: 'chrome.exe',
      rel: '\\Google\\Chrome\\Application\\chrome.exe',
    },
  },
  {
    label: 'Microsoft Edge',
    darwin: {
      bundleId: 'com.microsoft.edgemac',
      exe: 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    },
    linux: {
      desktopIds: ['microsoft-edge.desktop'],
      paths: ['/opt/microsoft/msedge/msedge'],
    },
    win32: {
      progIds: ['MSEdgeHTM'],
      image: 'msedge.exe',
      rel: '\\Microsoft\\Edge\\Application\\msedge.exe',
    },
  },
  {
    label: 'Brave',
    darwin: {
      bundleId: 'com.brave.browser',
      exe: 'Brave Browser.app/Contents/MacOS/Brave Browser',
    },
    linux: {
      desktopIds: ['brave-browser.desktop'],
      paths: ['/opt/brave.com/brave/brave'],
    },
    win32: {
      progIds: ['BraveHTML'],
      image: 'brave.exe',
      rel: '\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    },
  },
  {
    label: 'Arc',
    darwin: { bundleId: 'company.thebrowser.browser', exe: 'Arc.app/Contents/MacOS/Arc' },
  },
  {
    label: 'Opera',
    darwin: { bundleId: 'com.operasoftware.opera', exe: 'Opera.app/Contents/MacOS/Opera' },
    linux: {
      desktopIds: ['opera.desktop'],
      paths: ['/usr/lib/x86_64-linux-gnu/opera/opera', '/usr/lib/opera/opera'],
    },
    win32: { progIds: ['OperaStable'], image: 'opera.exe', rel: '\\Programs\\Opera\\opera.exe' },
  },
  {
    label: 'Vivaldi',
    darwin: { bundleId: 'com.vivaldi.vivaldi', exe: 'Vivaldi.app/Contents/MacOS/Vivaldi' },
    linux: {
      desktopIds: ['vivaldi-stable.desktop'],
      paths: ['/opt/vivaldi/vivaldi'],
    },
    win32: {
      progIds: ['VivaldiHTM'],
      image: 'vivaldi.exe',
      rel: '\\Vivaldi\\Application\\vivaldi.exe',
    },
  },
];

const WIN_ROOTS = ['LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)'] as const;

interface Machine {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists: (path: string) => boolean;
}

/** Where a browser's executable can be on this platform, whether or not it runs. */
function installPaths(browser: ChromiumFamilyBrowser, machine: Machine): string[] {
  if ('darwin' === machine.platform && browser.darwin !== undefined) {
    const home = machine.env['HOME']?.replace(/\/+$/, '');
    const app = `/Applications/${browser.darwin.exe}`;
    return home === undefined || 0 === home.length ? [app] : [app, `${home}${app}`];
  }
  if ('linux' === machine.platform && browser.linux !== undefined) {
    return browser.linux.paths;
  }
  const win = browser.win32;
  if ('win32' === machine.platform && win !== undefined) {
    return WIN_ROOTS.flatMap((key) => {
      const root = machine.env[key];
      return root === undefined || 0 === root.length ? [] : [`${root}${win.rel}`];
    });
  }
  return [];
}

/** The executable of `browser` among the running ones, if it runs. */
function runningPath(
  browser: ChromiumFamilyBrowser,
  running: readonly string[],
  machine: Machine,
): string | undefined {
  if ('darwin' === machine.platform) {
    const exe = browser.darwin?.exe;
    // The main executable only: a helper process lives deeper in the same bundle.
    return exe === undefined ? undefined : running.find((path) => path.endsWith(`/${exe}`));
  }
  if ('linux' === machine.platform) {
    return running.find((path) => true === browser.linux?.paths.includes(path));
  }
  const image = browser.win32?.image;
  if ('win32' === machine.platform && image !== undefined) {
    const runs = running.some((name) => name.toLowerCase() === image);
    return runs ? installPaths(browser, machine).find((path) => machine.exists(path)) : undefined;
  }
  return undefined;
}

function isDefault(browser: ChromiumFamilyBrowser, id: string, platform: NodeJS.Platform): boolean {
  const lower = id.toLowerCase();
  if ('darwin' === platform) {
    return browser.darwin?.bundleId === lower;
  }
  if ('linux' === platform) {
    return true === browser.linux?.desktopIds.includes(lower);
  }
  return true === browser.win32?.progIds.some((progId) => progId.toLowerCase() === lower);
}

/** True when the browser named `label` (as in `CHROMIUM_FAMILY`) runs on this machine now. */
export function runsNow(label: string, facts: BrowserFacts, machine: Machine): boolean {
  const browser = CHROMIUM_FAMILY.find((b) => b.label === label);
  return browser !== undefined && runningPath(browser, facts.running, machine) !== undefined;
}

/** The browser to launch in place of Playwright's own build, or undefined to use that build. */
export function preferredBrowser(
  facts: BrowserFacts,
  machine: Machine,
): PreferredBrowser | undefined {
  const id = facts.defaultId;
  if (id === undefined) {
    return undefined;
  }
  const browser = CHROMIUM_FAMILY.find((b) => isDefault(b, id, machine.platform));
  if (
    browser === undefined ||
    NEVER_LAUNCHED.has(browser.label) ||
    runningPath(browser, facts.running, machine) !== undefined
  ) {
    return undefined;
  }
  const path = installPaths(browser, machine).find(machine.exists);
  return path === undefined
    ? undefined
    : { label: browser.label, executablePath: path, source: BrowserSource.DEFAULT };
}

/** A probe gives up after this long and reads as "nothing found". */
const PROBE_TIMEOUT_MS = 3_000;

/** stdout of a command, or '' when it fails. */
function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      resolve(null === error ? stdout : '');
    });
  });
}

const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => 0 < line.length);

/** The handler LaunchServices keeps for `https` (else `http`), from the person's own preferences. */
async function darwinDefaultId(): Promise<string | undefined> {
  const plist = join(
    homedir(),
    'Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist',
  );
  const json = await run('plutil', ['-convert', 'json', '-o', '-', plist]);
  try {
    const parsed = JSON.parse(json) as { LSHandlers?: unknown };
    const handlers = Array.isArray(parsed.LSHandlers) ? (parsed.LSHandlers as unknown[]) : [];
    const roleFor = (scheme: string): string | undefined => {
      for (const handler of handlers) {
        const h = handler as { LSHandlerURLScheme?: unknown; LSHandlerRoleAll?: unknown };
        if (h.LSHandlerURLScheme === scheme && 'string' === typeof h.LSHandlerRoleAll) {
          return h.LSHandlerRoleAll;
        }
      }
      return undefined;
    };
    return roleFor('https') ?? roleFor('http');
  } catch {
    return undefined;
  }
}

/** `ProgId    REG_SZ    ChromeHTML` from the person's `https` choice. */
async function windowsDefaultId(): Promise<string | undefined> {
  const out = await run('reg', [
    'query',
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice',
    '/v',
    'ProgId',
  ]);
  return /ProgId\s+REG_SZ\s+(\S+)/.exec(out)?.[1];
}

/** Read the running executables and the default browser from this machine. */
export async function readBrowserFacts(platform: NodeJS.Platform): Promise<BrowserFacts> {
  if ('darwin' === platform) {
    const [ps, defaultId] = await Promise.all([run('ps', ['-axo', 'comm=']), darwinDefaultId()]);
    return { running: lines(ps), defaultId };
  }
  if ('linux' === platform) {
    const [ps, xdg] = await Promise.all([
      run('ps', ['-eo', 'args=']),
      run('xdg-settings', ['get', 'default-web-browser']),
    ]);
    // The executable is the first word. Chromium-family paths on Linux hold no space.
    const running = lines(ps).map((line) => line.split(' ')[0] ?? line);
    const defaultId = lines(xdg)[0];
    return { running, defaultId };
  }
  if ('win32' === platform) {
    const [tasks, defaultId] = await Promise.all([
      run('tasklist', ['/fo', 'csv', '/nh']),
      windowsDefaultId(),
    ]);
    const running = lines(tasks).map((line) => /^"([^"]+)"/.exec(line)?.[1] ?? line);
    return { running, defaultId };
  }
  return { running: [], defaultId: undefined };
}
