import { ActionType, ReticleCommand } from '@reticlehq/core';
import { describe, expect, it } from 'vitest';

import { ActKind, ActRefusal } from '../driver.js';
import type { ActRequest, UiDriver, UiRead } from '../driver.js';
import { UiRole } from '../ui-node.js';
import type { UiNode } from '../ui-node.js';
import { PeerCommands } from '../peer/commands.js';
import { PinnedDriver, findWindow } from './pin.js';

// Reticle Desktop opened a task's page in the person's own browser (Dia), joined Dia, and the
// realm pressed PageUp in the front window: the person's WhatsApp tab. A pinned session reads and
// acts on the task's window only.

const TASK = 'http://localhost:3000/tasks/7';
const CHAT = 'https://web.whatsapp.com/';

interface Tab {
  url: string;
  title: string;
  /** Who the tab is: the web area of the tab, as the helper knows it. */
  id?: string;
}

const ANOTHER_TAB =
  "the task's window shows another tab: the realm never acts on a tab of the person";

function node(role: UiRole, name: string, more: Partial<UiNode> = {}): UiNode {
  return { role, name, states: [], children: [], ...more };
}

/** A browser with windows in front-to-back order, the window that has the keyboard, and the front. */
function browser(tabs: Tab[]) {
  const state = {
    windows: tabs.map((tab, i) => ({ wid: 11 * (i + 1), tab })),
    key: 11 as number | undefined,
    front: true,
    /** A raise makes the window the key window. False: the system refuses it. */
    raises: true,
    /** False: the helper cannot read the tab of a window. */
    readable: true,
    /** Tabs whose page went away: the task's own navigation replaced them. */
    dead: new Set<string>(),
    /** The tab each pin of the helper is bound to. */
    bound: new Map<string, string>(),
    /** Runs in the helper between its own check and the action: a person who switches the tab. */
    beforeAct: undefined as (() => void) | undefined,
  };
  const tabOf = (tab: Tab): string => tab.id ?? tab.url;
  /** The check that the helper makes, as reticle-ax makes it. Absent: the window shows the tab. */
  const tabProblem = (wid: number, token: string, rebind: boolean): string | undefined => {
    const at = state.windows.find((w) => w.wid === wid);
    if (at === undefined) {
      return "the task's window is closed";
    }
    if (!state.readable) {
      return "the tab of the task's window cannot be read, so the realm does not act";
    }
    const bound = state.bound.get(token);
    if (bound === tabOf(at.tab)) {
      return undefined;
    }
    if (rebind && bound !== undefined && state.dead.has(bound)) {
      state.bound.set(token, tabOf(at.tab));
      return undefined;
    }
    return ANOTHER_TAB;
  };
  const window = (wid: number, tab: Tab, x: number): UiNode =>
    node(UiRole.WINDOW, tab.title, {
      windowId: wid,
      frame: [x, 0, 300, 300],
      children: [
        node(UiRole.TEXTBOX, 'Address', { value: tab.url, frame: [x, 0, 300, 20] }),
        node(UiRole.DOCUMENT, tab.title, {
          url: tab.url,
          frame: [x, 20, 300, 280],
          children: [
            node(UiRole.BUTTON, `${tab.title} button`, { frame: [x + 10, 30, 80, 20] }),
            node(UiRole.LINK, 'Docs', { frame: [x + 10, 60, 80, 20] }),
          ],
        }),
      ],
    });
  const read = (): UiRead => ({
    root: node(UiRole.APPLICATION, 'Dia', {
      children: state.windows.map((w, i) => window(w.wid, w.tab, i * 400)),
    }),
    unread: 0,
    unmapped: [],
    ...(state.key === undefined ? {} : { keyWindow: state.key }),
    front: state.front,
  });
  const asked: ActRequest[] = [];
  const driver: UiDriver = {
    subject: () => ({ app: 'Dia', pid: 5 }),
    read: () => Promise.resolve(read()),
    reach: () => Promise.resolve({ reach: 'yes' }),
    pinTab: (wid) => {
      const at = state.windows.find((w) => w.wid === wid);
      if (at === undefined || !state.readable) {
        return Promise.resolve({ error: "the tab of the task's window cannot be read" });
      }
      const token = `pin-${String(wid)}`;
      state.bound.set(token, tabOf(at.tab));
      return Promise.resolve({ tab: token });
    },
    checkTab: (wid, token, rebind) => Promise.resolve(tabProblem(wid, token, rebind)),
    act: (request) => {
      const before = read();
      if (request.pin !== undefined) {
        state.beforeAct?.();
        const problem = tabProblem(request.pin.windowId, request.pin.tab, request.pin.rebind);
        if (problem !== undefined) {
          return Promise.resolve({
            refused: ActRefusal.NOT_PINNED,
            detail: problem,
            delivered: false,
            reachable: false,
            settled: true,
            before,
            after: before,
          });
        }
      }
      asked.push(request);
      const at = state.windows[request.target.path[0] ?? -1];
      if (request.kind === ActKind.RAISE && at !== undefined && state.raises) {
        state.key = at.wid;
      }
      if ('Docs' === request.target.node.name && at !== undefined) {
        state.dead.add(tabOf(at.tab));
        at.tab = { url: 'https://docs.example.com/start', title: 'Docs page' };
      }
      return Promise.resolve({
        delivered: true,
        reachable: true,
        settled: true,
        before,
        after: read(),
      });
    },
  };
  return { state, driver, asked };
}

const instant = { waitMs: 1000, sleep: () => Promise.resolve(), now: () => 0 };

async function pinned(tabs: Tab[], pin: { url?: string; title?: string } = { url: TASK }) {
  const fake = browser(tabs);
  const found = await findWindow(fake.driver, pin, instant);
  if ('error' in found) {
    throw new Error(found.error);
  }
  const driver = new PinnedDriver(fake.driver, found, { now: () => 0 });
  const commands = new PeerCommands({
    driver,
    emit: () => undefined,
    sleep: () => Promise.resolve(),
  });
  return { ...fake, found, commands };
}

async function refOf(commands: PeerCommands, name: string): Promise<string> {
  const found = (await commands.answer(ReticleCommand.QUERY, { name })) as {
    elements: { ref: string }[];
  };
  const ref = found.elements[0]?.ref;
  if (ref === undefined) {
    throw new Error(`no element named ${name}`);
  }
  return ref;
}

function failure(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'no error',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
}

describe('findWindow', () => {
  it('pins the window whose page has the origin and the path of the task, among several', async () => {
    const fake = browser([
      { url: CHAT, title: 'WhatsApp' },
      { url: 'http://localhost:3000/other', title: 'Other' },
      { url: `${TASK}/edit?x=1`, title: 'Task 7' },
    ]);
    const found = await findWindow(fake.driver, { url: TASK }, instant);
    expect(found).toMatchObject({ windowId: 33, title: 'Task 7' });
  });

  it('pins a window by the start of its title', async () => {
    const fake = browser([
      { url: CHAT, title: 'WhatsApp' },
      { url: TASK, title: 'Task 7 - Dia' },
    ]);
    expect(await findWindow(fake.driver, { title: 'Task 7' }, instant)).toMatchObject({
      windowId: 22,
    });
  });

  it('fails when no window matches in the wait, and never takes the front window', async () => {
    const fake = browser([{ url: CHAT, title: 'WhatsApp' }]);
    let clock = 0;
    let slept = 0;
    const found = await findWindow(
      fake.driver,
      { url: TASK },
      {
        waitMs: 1000,
        now: () => clock,
        sleep: (ms) => {
          slept += 1;
          clock += ms;
          return Promise.resolve();
        },
      },
    );
    expect(slept).toBeGreaterThan(0);
    expect('error' in found ? found.error : '').toContain('no window of Dia shows');
  });

  it('fails when the helper gives no window number', async () => {
    const fake = browser([{ url: TASK, title: 'Task 7' }]);
    const read = fake.driver.read.bind(fake.driver);
    fake.driver.read = async () => {
      const got = await read();
      const strip = (n: UiNode): UiNode => {
        const { windowId: _drop, ...rest } = n;
        return { ...rest, children: n.children.map(strip) };
      };
      return { ...got, root: strip(got.root) };
    };
    const found = await findWindow(fake.driver, { url: TASK }, instant);
    expect('error' in found ? found.error : '').toContain('window number');
  });
});

describe('a pinned session', () => {
  const tabs = [
    { url: CHAT, title: 'WhatsApp' },
    { url: TASK, title: 'Task 7' },
  ];

  it('looks at the pinned window only', async () => {
    const { commands } = await pinned(tabs);
    const page = (await commands.answer(ReticleCommand.SNAPSHOT, {})) as { tree: string };
    expect(page.tree).toContain('Task 7 button');
    expect(page.tree).not.toContain('WhatsApp');
  });

  it('refuses a key when another window has the keyboard, and sends no key', async () => {
    const { commands, asked } = await pinned(tabs);
    const ref = await refOf(commands, 'Task 7 button');
    const why = await failure(
      commands.answer(ReticleCommand.ACT, {
        ref,
        action: ActionType.PRESS,
        args: { text: 'PageUp' },
      }),
    );
    expect(why).toContain("the task's window is not in front: Dia shows another tab or window");
    expect(asked).toHaveLength(0);
  });

  it('raises the window before a real click, and refuses when it stays behind', async () => {
    const { commands, asked, state } = await pinned(tabs);
    state.raises = false;
    const ref = await refOf(commands, 'Task 7 button');
    const why = await failure(
      commands.answer(ReticleCommand.ACT, {
        ref,
        action: ActionType.CLICK,
        args: { foreground: true },
      }),
    );
    expect(why).toContain("the task's window is not in front");
    expect(asked.map((r) => r.kind)).toEqual([ActKind.RAISE]);
    expect(asked[0]?.target.node.windowId).toBe(22);
  });

  it('clicks after the raise made the window the key window', async () => {
    const { commands, asked } = await pinned(tabs);
    const ref = await refOf(commands, 'Task 7 button');
    await commands.answer(ReticleCommand.ACT, {
      ref,
      action: ActionType.CLICK,
      args: { foreground: true },
    });
    expect(asked.map((r) => r.kind)).toEqual([ActKind.RAISE, ActKind.CLICK]);
  });

  it('presses an element of the pinned window through the accessibility API when it is behind', async () => {
    const { commands, asked } = await pinned(tabs);
    const ref = await refOf(commands, 'Task 7 button');
    const done = (await commands.answer(ReticleCommand.ACT, { ref, action: ActionType.CLICK })) as {
      ok: boolean;
    };
    expect(done.ok).toBe(true);
    expect(asked.map((r) => r.kind)).toEqual([ActKind.PRESS]);
    // The window is the second of the application: the helper finds the element by that place.
    expect(asked[0]?.target.path[0]).toBe(1);
  });

  it('refuses an action after the tab of the window changed to another origin, and hides that tab', async () => {
    const { commands, asked, state } = await pinned(tabs);
    // A control of the browser, which stays when the tab changes.
    const ref = await refOf(commands, 'Address');
    const task = state.windows[1];
    if (task !== undefined) {
      task.tab = { url: 'https://bank.example/accounts', title: 'Bank' };
    }
    const why = await failure(
      commands.answer(ReticleCommand.ACT, { ref, action: ActionType.CLICK }),
    );
    expect(why).toContain('the realm never acts on a tab of the person. No action was sent.');
    expect(why).not.toContain('bank.example');
    expect(asked).toHaveLength(0);
    const page = (await commands.answer(ReticleCommand.SNAPSHOT, {})) as { tree: string };
    expect(page.tree).not.toContain('Bank button');
    expect(page.tree).toContain('not read');
  });

  it('allows the pages that an action of the task opened in its window', async () => {
    const { commands, asked } = await pinned(tabs);
    await commands.answer(ReticleCommand.ACT, {
      ref: await refOf(commands, 'Docs'),
      action: ActionType.CLICK,
    });
    const next = await refOf(commands, 'Docs page button');
    await commands.answer(ReticleCommand.ACT, { ref: next, action: ActionType.CLICK });
    expect(asked.map((r) => r.target.node.name)).toEqual(['Docs', 'Docs page button']);
  });

  it('refuses an action when the window was closed', async () => {
    const { commands, asked, state } = await pinned(tabs);
    const ref = await refOf(commands, 'Task 7 button');
    state.windows = state.windows.slice(0, 1);
    const why = await failure(
      commands.answer(ReticleCommand.ACT, { ref, action: ActionType.CLICK }),
    );
    expect(why).toMatch(/closed|no longer resolves/);
    expect(asked).toHaveLength(0);
  });
  it('refuses another tab of the same origin, which a person opened beside the task', async () => {
    const { commands, asked, state } = await pinned(tabs);
    const ref = await refOf(commands, 'Address');
    const task = state.windows[1];
    if (task !== undefined) {
      task.tab = { url: `${TASK}/settings`, title: 'Settings', id: 'person' };
    }
    const why = await failure(
      commands.answer(ReticleCommand.ACT, { ref, action: ActionType.CLICK }),
    );
    expect(why).toContain('the realm never acts on a tab of the person. No action was sent.');
    expect(asked).toHaveLength(0);
    const page = (await commands.answer(ReticleCommand.SNAPSHOT, {})) as { tree: string };
    expect(page.tree).not.toContain('Settings button');
  });

  it('refuses when the tab changes between the check and the action', async () => {
    const { commands, asked, state } = await pinned(tabs);
    const ref = await refOf(commands, 'Task 7 button');
    state.beforeAct = () => {
      const task = state.windows[1];
      if (task !== undefined) {
        task.tab = { url: TASK, title: 'Task 7', id: 'person' };
      }
    };
    const why = await failure(
      commands.answer(ReticleCommand.ACT, { ref, action: ActionType.CLICK }),
    );
    expect(why).toContain('never acts on a tab of the person. No action was sent.');
    expect(asked).toHaveLength(0);
  });

  it('refuses when the tab cannot be read, and never falls back to the origin', async () => {
    const { commands, asked, state } = await pinned(tabs);
    const ref = await refOf(commands, 'Address');
    state.readable = false;
    const why = await failure(
      commands.answer(ReticleCommand.ACT, { ref, action: ActionType.CLICK }),
    );
    expect(why).toContain('cannot be read');
    expect(asked).toHaveLength(0);
  });

  it('does not open when the helper cannot name the tab', async () => {
    const fake = browser(tabs);
    fake.state.readable = false;
    const found = await findWindow(fake.driver, { url: TASK }, instant);
    expect('error' in found ? found.error : '').toContain('cannot be read');
  });

  it('does not open when the helper has no way to pin a tab', async () => {
    const fake = browser(tabs);
    const rest: UiDriver = { ...fake.driver };
    delete rest.pinTab;
    const found = await findWindow(rest, { url: TASK }, instant);
    expect('error' in found ? found.error : '').toContain('cannot pin a tab');
  });
  it('still refuses another origin in the pinned tab, which the task did not open', async () => {
    const { commands, asked, state } = await pinned(tabs);
    const ref = await refOf(commands, 'Address');
    const task = state.windows[1];
    if (task !== undefined) {
      task.tab = { url: 'https://bank.example/', title: 'Bank', id: TASK };
    }
    const why = await failure(
      commands.answer(ReticleCommand.ACT, { ref, action: ActionType.CLICK }),
    );
    expect(why).toContain("the task's window shows another page");
    expect(asked).toHaveLength(0);
  });
});
