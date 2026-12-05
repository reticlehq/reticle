/**
 * Which browser the engine launches, in the order the founder chose:
 *
 *  1. A Chromium-family browser that is already running (Dia, Google Chrome, Microsoft Edge, Brave,
 *     Arc, Opera, Vivaldi). It is launched as its own instance, with its own new profile.
 *  2. Else the system default browser, when it is Chromium-family.
 *  3. Else Playwright's own pinned Chromium, as before.
 *
 * Safari and Firefox are skipped: Playwright cannot drive them through this path.
 */
import { describe, expect, it } from 'vitest';
import { ChromiumPathProblem } from './command/cli/doctor/browser/chromium-hint.js';
import {
  BrowserSource,
  launchChromium,
  resolveChromiumTarget,
  type BrowserFacts,
  type ChromiumTargetDeps,
} from './launch-chromium.js';
import type { ChromiumLaunchOptions } from './chromium-launch-options.js';

const BUNDLED = '/cache/ms-playwright/chromium-1223/chrome';
const MAC_DIA = '/Applications/Dia.app/Contents/MacOS/Dia';
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MAC_BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const MAC_SAFARI = '/Applications/Safari.app/Contents/MacOS/Safari';
const CHROME_HELPER =
  '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper';

function machine(
  present: string[],
  facts: BrowserFacts,
  opts: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
) {
  const files = new Set(present);
  let installs = 0;
  const announced: string[] = [];
  const deps: ChromiumTargetDeps = {
    executablePath: () => BUNDLED,
    exists: (p) => files.has(p),
    pathProblem: (p) => (files.has(p) ? undefined : ChromiumPathProblem.MISSING),
    platform: opts.platform ?? 'darwin',
    env: opts.env ?? { HOME: '/Users/me' },
    install: () => {
      installs += 1;
      files.add(BUNDLED);
      return Promise.resolve(true);
    },
    announce: (line) => announced.push(line),
    browserFacts: () => Promise.resolve(facts),
  };
  return { deps, announced, installs: () => installs };
}

describe('the browser the engine launches', () => {
  it('takes a running Dia over a default Chrome, and over the bundled build', async () => {
    const m = machine([BUNDLED, MAC_DIA, MAC_CHROME], {
      running: [CHROME_HELPER, MAC_DIA],
      defaultId: 'com.google.Chrome',
    });

    expect(await resolveChromiumTarget(m.deps)).toEqual({
      found: true,
      executablePath: MAC_DIA,
      source: BrowserSource.RUNNING,
      label: 'Dia',
    });
    expect(m.announced.join('\n')).toMatch(/running Dia/);
  });

  it('takes the running browser that comes first in the order when two run', async () => {
    const m = machine([MAC_CHROME, MAC_BRAVE], {
      running: [MAC_BRAVE, MAC_CHROME],
      defaultId: undefined,
    });

    expect(await resolveChromiumTarget(m.deps)).toMatchObject({
      executablePath: MAC_CHROME,
      source: BrowserSource.RUNNING,
    });
  });

  it('takes the default browser when no Chromium-family browser runs', async () => {
    const m = machine([BUNDLED, MAC_CHROME], {
      running: [MAC_SAFARI, CHROME_HELPER],
      defaultId: 'com.google.Chrome',
    });

    expect(await resolveChromiumTarget(m.deps)).toEqual({
      found: true,
      executablePath: MAC_CHROME,
      source: BrowserSource.DEFAULT,
      label: 'Google Chrome',
    });
  });

  it('finds a default browser in ~/Applications', async () => {
    const home = `/Users/me${MAC_BRAVE}`;
    const m = machine([home], { running: [], defaultId: 'com.brave.Browser' });

    expect(await resolveChromiumTarget(m.deps)).toMatchObject({
      executablePath: home,
      source: BrowserSource.DEFAULT,
    });
  });

  it('skips a default Safari and uses the Playwright Chromium', async () => {
    const m = machine([BUNDLED, MAC_SAFARI], {
      running: [MAC_SAFARI],
      defaultId: 'com.apple.Safari',
    });

    expect(await resolveChromiumTarget(m.deps)).toEqual({ found: true });
  });

  it('skips a default browser that is not on disk', async () => {
    const m = machine([BUNDLED], { running: [], defaultId: 'com.google.Chrome' });

    expect(await resolveChromiumTarget(m.deps)).toEqual({ found: true });
  });

  it('installs the Playwright Chromium when no browser is installed at all', async () => {
    const m = machine([], { running: [], defaultId: undefined });

    expect(await resolveChromiumTarget(m.deps)).toEqual({ found: true });
    expect(m.installs()).toBe(1);
  });

  it('reads a running browser and the default on Linux', async () => {
    const running = machine(
      ['/opt/brave.com/brave/brave', '/opt/google/chrome/chrome'],
      {
        running: ['/opt/brave.com/brave/brave'],
        defaultId: 'google-chrome.desktop',
      },
      { platform: 'linux', env: {} },
    );
    expect(await resolveChromiumTarget(running.deps)).toMatchObject({
      executablePath: '/opt/brave.com/brave/brave',
      source: BrowserSource.RUNNING,
    });

    const byDefault = machine(
      ['/opt/google/chrome/chrome'],
      { running: [], defaultId: 'google-chrome.desktop' },
      { platform: 'linux', env: {} },
    );
    expect(await resolveChromiumTarget(byDefault.deps)).toMatchObject({
      executablePath: '/opt/google/chrome/chrome',
      source: BrowserSource.DEFAULT,
    });
  });

  it('reads a running browser and the default on Windows', async () => {
    const edge = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';
    const env = { PROGRAMFILES: 'C:\\Program Files' };
    const running = machine(
      [edge],
      { running: ['MSEDGE.EXE'], defaultId: undefined },
      { platform: 'win32', env },
    );
    expect(await resolveChromiumTarget(running.deps)).toMatchObject({
      executablePath: edge,
      source: BrowserSource.RUNNING,
    });

    const byDefault = machine(
      [edge],
      { running: [], defaultId: 'MSEdgeHTM' },
      { platform: 'win32', env },
    );
    expect(await resolveChromiumTarget(byDefault.deps)).toMatchObject({
      executablePath: edge,
      source: BrowserSource.DEFAULT,
    });
  });

  it('falls back to the Playwright Chromium when the chosen browser does not launch', async () => {
    const m = machine([BUNDLED, MAC_DIA], { running: [MAC_DIA], defaultId: undefined });
    const calls: ChromiumLaunchOptions[] = [];

    const browser = await launchChromium(
      {
        executablePath: () => BUNDLED,
        launch: (opts: ChromiumLaunchOptions) => {
          calls.push(opts);
          return opts.executablePath === MAC_DIA
            ? Promise.reject(new Error('Dia refused the automation pipe'))
            : Promise.resolve('bundled-browser');
        },
      },
      true,
      m.deps,
    );

    expect(browser).toBe('bundled-browser');
    expect(calls.map((c) => c.executablePath)).toEqual([MAC_DIA, undefined]);
  });
});
