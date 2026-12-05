import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { ActKind, ActRefusal, Delivery } from '../driver.js';
import { place } from '../ui-node.js';
import { MacDriver, removeCaptures } from './mac-driver.js';

const tree: unknown = JSON.parse(
  readFileSync(new URL('recorded/fixture-app.json', import.meta.url), 'utf8'),
);

function driverAnswering(act: unknown): { driver: MacDriver; calls: string[][] } {
  const calls: string[][] = [];
  const driver = new MacDriver({
    helper: 'reticle-ax',
    app: 'fixture',
    pid: 7,
    run: (_file, args) => {
      calls.push([...args]);
      const answer = 'tree' === args[0] ? { tree, unread: 0, windowsNotOnScreen: 2 } : act;
      return Promise.resolve(JSON.stringify(answer));
    },
  });
  return { driver, calls };
}

describe('MacDriver', () => {
  // A pinned session checks its tab in the same helper call as the action, so a tab that changes
  // between the check and the action is caught.
  it('binds a tab, checks it, and sends the pin with the action', async () => {
    const { driver, calls } = driverAnswering({ refused: 'not-pinned', detail: 'another tab' });
    const answers: Record<string, unknown> = {
      'pin-tab': { tab: 'tok-1' },
      tab: { same: false, detail: 'another tab' },
    };
    const asked = new MacDriver({
      helper: 'reticle-ax',
      app: 'fixture',
      pid: 7,
      run: (_file, args) => {
        calls.push([...args]);
        const answer = answers[args[0] ?? ''] ?? { tree, unread: 0 };
        return Promise.resolve(JSON.stringify(answer));
      },
    });
    expect(await asked.pinTab(42)).toEqual({ tab: 'tok-1' });
    expect(calls.at(-1)).toEqual(['pin-tab', '7', '42']);
    expect(await asked.checkTab(42, 'tok-1', true)).toBe('another tab');
    expect(calls.at(-1)).toEqual(['tab', '7', '42', 'tok-1', 'rebind']);
    await driver.read();
    const target = place((await driver.read()).root)[1];
    if (target === undefined) {
      throw new Error('no window in the recorded tree');
    }
    const outcome = await driver.act({
      target,
      kind: ActKind.PRESS,
      delivery: Delivery.USER_PATH,
      budgetMs: 100,
      quietMs: 50,
      watch: [],
      pin: { windowId: 42, tab: 'tok-1', rebind: false },
    });
    expect(outcome.refused).toBe(ActRefusal.NOT_PINNED);
    expect(calls.at(-1)?.[8]).toBe('user-path:50::pin=42.tok-1.');
  });

  // A pinned session finds the task's window by its number and its page, and checks before a key
  // that the window has the keyboard. The helper gives these; the driver must not drop them.
  it('keeps the window number, the page address, the key window and the front', async () => {
    const page = {
      role: 'AXApplication',
      children: [
        {
          role: 'AXWindow',
          title: 'Task 7',
          wid: 42,
          children: [{ role: 'AXWebArea', url: 'http://localhost:3000/tasks/7', children: [] }],
        },
      ],
    };
    const driver = new MacDriver({
      helper: 'reticle-ax',
      app: 'Dia',
      pid: 7,
      run: () =>
        Promise.resolve(JSON.stringify({ tree: page, unread: 0, keyWindow: 42, front: false })),
    });
    const read = await driver.read();
    const window = read.root.children[0];
    expect(window?.windowId).toBe(42);
    expect(window?.children[0]?.url).toBe('http://localhost:3000/tasks/7');
    expect(read.keyWindow).toBe(42);
    expect(read.front).toBe(false);
  });

  // The daemon deletes a picture after it reads it. A picture it never read (a command that timed
  // out, a read that failed) stayed in the temporary folder: 25 pictures of a person's screen were
  // found there after two days of work. The driver removes every picture it wrote when it stops.
  it('removes the pictures it wrote when it stops', async () => {
    const driver = new MacDriver({
      helper: 'reticle-ax',
      app: 'fixture',
      pid: 7,
      run: (_file, args) => {
        if ('tree' === args[0]) {
          return Promise.resolve(JSON.stringify({ tree, unread: 0 }));
        }
        writeFileSync(args[2] ?? '', 'png');
        return Promise.resolve(JSON.stringify({ ok: true, window: [0, 0, 10, 10], scale: 1 }));
      },
    });
    const taken = await driver.capture();
    const path = taken.ok ? taken.path : '';
    expect(existsSync(path)).toBe(true);
    removeCaptures();
    expect(existsSync(path)).toBe(false);
  });

  // A Finder session's step pictures showed a stale window: the helper took the largest window.
  it('names the window to take, when the caller gives one', async () => {
    const { driver, calls } = driverAnswering({ ok: true, window: [1, 2, 3, 4], scale: 1 });
    await driver.capture({ window: [10, 20, 300, 200] });
    expect(calls.at(-1)?.slice(3)).toEqual(['window=10,20,300,200']);
  });

  // Numbers gives its sheet only to a screen reader. Under Stage Manager an application opened in
  // the background has no window on the screen, so a test of the switch at join time saw nothing
  // to compare. The driver tries the switch at the first read that has a window, and once.
  it('tries the screen reader switch once, at the first read that has a window', async () => {
    const calls: string[][] = [];
    let windows: unknown[] = [];
    const driver = new MacDriver({
      helper: 'reticle-ax',
      app: 'Numbers',
      pid: 7,
      screenReaderSwitch: true,
      run: (_file, args) => {
        calls.push([...args]);
        const answer =
          'tree' === args[0]
            ? { tree: { role: 'AXApplication', children: windows }, unread: 0 }
            : { set: true };
        return Promise.resolve(JSON.stringify(answer));
      },
    });
    await driver.read();
    expect(calls.filter(([command]) => 'web-tree' === command)).toEqual([]);
    windows = [{ role: 'AXWindow', title: 'costs', children: [] }];
    await driver.read();
    await driver.read();
    expect(calls.filter(([command]) => 'web-tree' === command)).toEqual([['web-tree', '7', 'try']]);
  });

  it('asks the helper for the element it last read at that place', async () => {
    const { driver, calls } = driverAnswering({
      delivered: true,
      reachable: true,
      settled: true,
      before: tree,
      after: tree,
      unreadBefore: 0,
      unreadAfter: 1,
    });
    const read = await driver.read();
    expect(read.windowsNotOnScreen).toBe(2);
    const save = place(read.root).find((p) => 'Save' === p.node.name);
    expect(save).toBeDefined();
    if (save === undefined) {
      return;
    }
    const outcome = await driver.act({
      target: save,
      kind: ActKind.PRESS,
      delivery: Delivery.USER_PATH,
      budgetMs: 500,
      watch: ['/tmp/out'],
    });
    expect(calls[1]).toEqual([
      'act',
      '7',
      '0.2',
      'AXButton',
      'Save',
      'press',
      '',
      '500',
      'user-path',
      '/tmp/out',
    ]);
    expect(outcome.delivered).toBe(true);
    expect(outcome.after.unread).toBe(1);
  });

  // Focus raised a Finder window, and the next Meta+w closed another one: the window was not the
  // key window. The helper now says so, and the words reach the caller.
  it('passes on why an action that ran was not done', async () => {
    const { driver } = driverAnswering({
      delivered: false,
      reachable: true,
      settled: true,
      before: tree,
      after: tree,
      unreadBefore: 0,
      unreadAfter: 0,
      detail: 'the window did not become the key window',
    });
    const target = place((await driver.read()).root)[2];
    if (target === undefined) {
      throw new Error('no target');
    }
    const outcome = await driver.act({
      target,
      kind: ActKind.RAISE,
      delivery: Delivery.FOREGROUND,
      budgetMs: 500,
      watch: [],
    });
    expect(outcome.delivered).toBe(false);
    expect(outcome.detail).toBe('the window did not become the key window');
  });

  it('tells the helper when a cover is allowed', async () => {
    const { driver, calls } = driverAnswering({ refused: 'unreachable' });
    const read = await driver.read();
    const target = place(read.root)[2];
    if (target === undefined) {
      throw new Error('no target');
    }
    const base = { target, kind: ActKind.CLICK, budgetMs: 500, watch: [] };
    await driver.act({ ...base, delivery: Delivery.FOREGROUND, occluded: true });
    await driver.act({ ...base, delivery: Delivery.FOREGROUND, quietMs: 250, occluded: true });
    await driver.act({ ...base, delivery: Delivery.FOREGROUND });
    expect(calls.slice(-3).map((call) => call[8])).toEqual([
      'foreground::occluded',
      'foreground:250:occluded',
      'foreground',
    ]);
  });

  it('passes a refusal on, and refuses by itself before any read', async () => {
    const { driver, calls } = driverAnswering({ refused: 'unreachable' });
    const read = await driver.read();
    const target = place(read.root)[2];
    expect(target).toBeDefined();
    if (target === undefined) {
      return;
    }
    const request = {
      target,
      kind: ActKind.PRESS,
      delivery: Delivery.USER_PATH,
      budgetMs: 500,
      watch: [],
    };
    expect((await driver.act(request)).refused).toBe(ActRefusal.UNREACHABLE);

    const fresh = driverAnswering({}).driver;
    expect((await fresh.act(request)).refused).toBe(ActRefusal.STALE);
    expect(calls).toHaveLength(2);
  });

  // The helper refused a window action with `bad-value` or `no-window`. Neither was in ActRefusal,
  // so the answer fell through to the schema of a done action, and the agent got a raw zod error
  // ("delivered: expected boolean, received undefined") in place of the refusal.
  it.each([
    ['bad-value', ActRefusal.BAD_VALUE],
    ['no-window', ActRefusal.NO_WINDOW],
    // A dialog of macOS over the target: the realm refuses, and names the dialog.
    ['system-dialog', 'system-dialog'],
  ])('passes the helper refusal %s on', async (sent, expected) => {
    const { driver } = driverAnswering({ refused: sent, detail: 'the helper says why' });
    const target = place((await driver.read()).root)[2];
    expect(target).toBeDefined();
    if (target === undefined) {
      return;
    }
    const outcome = await driver.act({
      target,
      kind: ActKind.PRESS,
      delivery: Delivery.USER_PATH,
      budgetMs: 500,
      watch: [],
    });
    expect(outcome.refused).toBe(expected);
  });

  it('fails loudly when the helper has no permission', async () => {
    const driver = new MacDriver({
      helper: 'reticle-ax',
      app: 'fixture',
      pid: 7,
      run: () => Promise.resolve(JSON.stringify({ error: 'not-trusted' })),
    });
    await expect(driver.read()).rejects.toThrow(/Accessibility/);
  });

  // Claude Cowork starts the MCP server through a helper that gives up its claim, so macOS asks
  // Accessibility permission for `node`, not for a terminal. The error said "Allow the terminal",
  // and a person in Cowork has no terminal to allow: every read failed.
  it('names the program that macOS asks permission for', async () => {
    const driver = new MacDriver({
      helper: 'reticle-ax',
      app: 'fixture',
      pid: 7,
      run: () =>
        Promise.resolve(
          JSON.stringify({ error: 'not-trusted', responsible: '/usr/local/bin/node' }),
        ),
    });
    await expect(driver.read()).rejects.toThrow(/switch on node \(\/usr\/local\/bin\/node\)/);
  });

  it('names the application, not its binary, when an app bundle is responsible', async () => {
    const driver = new MacDriver({
      helper: 'reticle-ax',
      app: 'fixture',
      pid: 7,
      run: () =>
        Promise.resolve(
          JSON.stringify({
            error: 'not-trusted',
            responsible: '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
          }),
        ),
    });
    await expect(driver.read()).rejects.toThrow(/switch on Visual Studio Code\b/);
  });

  it('says that the application is not running, when the helper finds no process', async () => {
    const driver = new MacDriver({
      helper: 'reticle-ax',
      app: 'fixture',
      pid: 7,
      run: () => Promise.resolve(JSON.stringify({ error: 'app-gone' })),
    });
    await expect(driver.read()).rejects.toThrow(/fixture \(7\) is not running/);
  });

  // With the screen locked the application read as one with no window, and an agent then looked
  // for a window that was there all the time.
  it('says that the screen is locked, when the helper finds it so', async () => {
    const driver = new MacDriver({
      helper: 'reticle-ax',
      app: 'fixture',
      pid: 7,
      run: () => Promise.resolve(JSON.stringify({ error: 'screen-locked' })),
    });
    await expect(driver.read()).rejects.toThrow(/The screen is locked/);
  });

  // A realm that can read the window of Reticle can press Resume in it, and Pause is then no stop.
  it('does not read or act on the window of Reticle itself', async () => {
    const driver = new MacDriver({
      helper: 'reticle-ax',
      app: 'reticle-hud',
      pid: 7,
      run: () => Promise.resolve(JSON.stringify({ error: 'own-window' })),
    });
    await expect(driver.read()).rejects.toThrow(/the window of Reticle itself/);
  });
});
