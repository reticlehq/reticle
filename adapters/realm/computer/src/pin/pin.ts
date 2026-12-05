/**
 * A session pinned to one window of an application: the window of the task.
 *
 * A person's browser holds their mail, chat and bank tabs. A realm that joined the browser read and
 * acted on its front window, and that was a tab of the person: a key went to their chat. With a pin
 * the realm finds the task's window when it opens, reads only that window, and checks it again
 * before each action.
 *
 * The rule, before each action:
 * - The pinned window (by its window number) is still open.
 * - It shows the pinned TAB: the web area that showed in it at the open, which the helper keeps.
 *   Another tab is refused, also on the same origin: a person keeps their own signed-in tab of the
 *   same site beside the task's tab. A tab that the helper cannot read is refused too: there is no
 *   fall back to the origin.
 * - The tab is bound again only when its page went away (its web area lost its parent) in the few
 *   seconds after a click or a press of the task in its page: the task's own navigation. A tab
 *   that the person switched away from keeps its parent, and is refused. A closed tab leaves an
 *   invalid web area, and is refused: the tab that shows next is the person's.
 * - Its page has an allowed origin as well: the origin of the pin, the origin of the page at the
 *   pin, or an origin that the window showed in those few seconds. A key never adds an origin.
 * - Keys and the real pointer go to the window in front, so for them the pinned window must be the
 *   key window of the application, and for the real pointer the application must be in front. When
 *   the caller asked for the foreground, the window is raised first.
 * The helper checks the tab and the key window again in the same call as the action, just before
 * it, and before each key that it types. A refusal says why in words, and nothing is sent.
 *
 * ponytail: the signals are Dia's (Chromium). Tested live: own navigation on the same origin and
 * across origins, a switch to another tab, a closed tab, and a link that opens a new tab. Not
 * tested: a tab dragged to another window. Another browser needs the same probe before it is used.
 */
import { ActKind, ActRefusal, Delivery } from '../driver.js';
import type {
  ActOutcome,
  ActRequest,
  CaptureHow,
  Captured,
  PictureText,
  ReachAnswer,
  TabPin,
  UiDriver,
  UiRead,
} from '../driver.js';
import { UiRole, place } from '../ui-node.js';
import type { Placed, UiNode } from '../ui-node.js';

/** What `reticle_open_realm` takes as `window`: the task's page address, or its window title. */
export interface WindowPin {
  /** Matched by origin, and by path prefix. */
  url?: string;
  /** Matched as the whole title, or as its start. */
  title?: string;
}

export interface PinnedWindow {
  windowId: number;
  title: string;
  /** The address of the page in the window when it was pinned. */
  url?: string;
  /** The token of the pinned tab in the helper. Empty: the window has no page, and no tab. */
  tab: string;
  pin: WindowPin;
}

export interface FindOptions {
  waitMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** How long an open waits for the task's window to show. */
export const PIN_WAIT_MS = 10_000;
const LOOK_EVERY_MS = 250;
/** How long after a click of the task in its page a new origin in its window is the task's own. */
const NAVIGATION_GRACE_MS = 5_000;

/** Said in the place of a page that the task did not open. */
export const PAGE_NOT_READ = "the task's window shows another page. Its content is not read.";

const KEYBOARD: ReadonlySet<ActKind> = new Set([ActKind.TYPE, ActKind.KEY]);
const POINTER: ReadonlySet<ActKind> = new Set([
  ActKind.CLICK,
  ActKind.DBLCLICK,
  ActKind.RIGHTCLICK,
  ActKind.HOVER,
  ActKind.DRAG,
  ActKind.WHEEL,
]);
/** The actions in a page that can open another page: a link, a button of a form. */
const NAVIGATES: ReadonlySet<ActKind> = new Set([ActKind.PRESS, ActKind.CLICK, ActKind.DBLCLICK]);

function parse(url: string | undefined): URL | undefined {
  if (url === undefined) {
    return undefined;
  }
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

function windowsOf(root: UiNode): UiNode[] {
  return root.children.filter((child) => child.role === UiRole.WINDOW);
}

/** The page of a window: its first web view, the one of the tab that shows. */
function pageOf(window: UiNode): UiNode | undefined {
  return place(window).find((p) => p.node.role === UiRole.DOCUMENT)?.node;
}

/** True when `seen` has the origin of `pin`, and a path that starts with the path of `pin`. */
export function urlMatches(pin: string, seen: string | undefined): boolean {
  const want = parse(pin);
  const got = parse(seen);
  if (want === undefined || got === undefined || want.origin !== got.origin) {
    return false;
  }
  const path = want.pathname;
  const under = path.endsWith('/') ? path : `${path}/`;
  return got.pathname === path || got.pathname.startsWith(under);
}

function matches(window: UiNode, pin: WindowPin): boolean {
  const title = pin.title;
  return (
    (pin.url === undefined || urlMatches(pin.url, pageOf(window)?.url)) &&
    (title === undefined || window.name === title || window.name.startsWith(title))
  );
}

function described(pin: WindowPin): string {
  return [
    ...(pin.url === undefined ? [] : [`the page ${pin.url}`]),
    ...(pin.title === undefined ? [] : [`the title "${pin.title}"`]),
  ].join(' and ');
}

/**
 * The window of the application that matches the pin, looked for until `waitMs` ends. With none,
 * an error: the session is not opened, and the front window is never taken in its place.
 */
export async function findWindow(
  driver: UiDriver,
  pin: WindowPin,
  options: FindOptions,
): Promise<PinnedWindow | { error: string }> {
  if (pin.url === undefined && pin.title === undefined) {
    return { error: 'a window pin needs `url` or `title`.' };
  }
  if (pin.url !== undefined && parse(pin.url) === undefined) {
    return { error: `the window pin url "${pin.url}" is not an address.` };
  }
  const app = driver.subject().app;
  const until = options.now() + options.waitMs;
  for (;;) {
    const windows = windowsOf((await driver.read()).root);
    if (windows.length > 0 && windows.every((w) => w.windowId === undefined)) {
      return {
        error: `the helper of this system gives no window number for ${app}, so no window can be pinned.`,
      };
    }
    const found = windows.find((w) => w.windowId !== undefined && matches(w, pin));
    if (found?.windowId !== undefined) {
      return bindTab(driver, found, found.windowId, pin);
    }
    if (options.now() >= until) {
      return {
        error: `no window of ${app} shows ${described(pin)} after ${String(options.waitMs)} ms. The session was not opened: it never acts on another window. Open the task's page in ${app} first, then open the realm again.`,
      };
    }
    await options.sleep(LOOK_EVERY_MS);
  }
}

/** The window with its tab bound in the helper. A window with a page and no tab is an error. */
async function bindTab(
  driver: UiDriver,
  window: UiNode,
  windowId: number,
  pin: WindowPin,
): Promise<PinnedWindow | { error: string }> {
  if (driver.pinTab === undefined) {
    return { error: 'the helper of this system cannot pin a tab, so no window can be pinned.' };
  }
  const bound = await driver.pinTab(windowId);
  if ('error' in bound) {
    return { error: `${bound.error}. The session was not opened.` };
  }
  const url = pageOf(window)?.url;
  if (url !== undefined && '' === bound.tab) {
    return { error: "the tab of the task's window cannot be read. The session was not opened." };
  }
  return {
    windowId,
    title: window.name,
    ...(url === undefined ? {} : { url }),
    tab: bound.tab,
    pin,
  };
}

function originOf(url: string | undefined): string | undefined {
  const parsed = parse(url);
  return parsed === undefined || 'null' === parsed.origin ? undefined : parsed.origin;
}

/** The window with its first page in the place of the given one. */
function withPage(window: UiNode, page: UiNode): UiNode {
  let done = false;
  const swap = (n: UiNode): UiNode => {
    if (!done && n.role === UiRole.DOCUMENT) {
      done = true;
      return page;
    }
    return done ? n : { ...n, children: n.children.map(swap) };
  };
  return swap(window);
}

export class PinnedDriver implements UiDriver {
  readonly #inner: UiDriver;
  readonly #pinned: PinnedWindow;
  readonly #now: () => number;
  readonly #allowed = new Set<string>();
  #graceUntil = Number.NEGATIVE_INFINITY;
  /** The place of the window among the children of the application, at the last read. */
  #at: number | undefined;

  constructor(inner: UiDriver, pinned: PinnedWindow, deps: { now: () => number }) {
    this.#inner = inner;
    this.#pinned = pinned;
    this.#now = deps.now;
    for (const origin of [originOf(pinned.pin.url), originOf(pinned.url)]) {
      if (origin !== undefined) {
        this.#allowed.add(origin);
      }
    }
  }

  subject(): { app: string; pid: number } {
    return this.#inner.subject();
  }

  async read(): Promise<UiRead> {
    const full = await this.#inner.read();
    return this.#narrow(full, true, await this.#tabProblem());
  }

  /** The pin that the helper checks in the same call as an action. */
  #pin(): TabPin {
    return {
      windowId: this.#pinned.windowId,
      tab: this.#pinned.tab,
      rebind: this.#now() <= this.#graceUntil,
    };
  }

  /** Why the window does not show the pinned tab now. Undefined: it does, or it has no page. */
  async #tabProblem(): Promise<string | undefined> {
    if ('' === this.#pinned.tab) {
      return undefined;
    }
    if (this.#inner.checkTab === undefined) {
      return "the tab of the task's window cannot be read, so the realm does not act";
    }
    const { windowId, tab, rebind } = this.#pin();
    return this.#inner.checkTab(windowId, tab, rebind);
  }

  /**
   * The read with the pinned window alone. A page that the task did not open, or another tab, is
   * not read.
   */
  #narrow(read: UiRead, remember: boolean, tabWrong?: string): UiRead {
    const at = read.root.children.findIndex(
      (child) => child.role === UiRole.WINDOW && child.windowId === this.#pinned.windowId,
    );
    if (remember) {
      this.#at = -1 === at ? undefined : at;
    }
    const window = read.root.children[at];
    if (window !== undefined && this.#now() <= this.#graceUntil) {
      const origin = originOf(pageOf(window)?.url);
      if (origin !== undefined) {
        this.#allowed.add(origin);
      }
    }
    const shown =
      window === undefined || (tabWrong === undefined && this.#pageProblem(window) === undefined)
        ? window
        : withPage(window, {
            role: UiRole.DOCUMENT,
            name: '',
            states: [],
            children: [{ role: UiRole.TEXT, name: PAGE_NOT_READ, states: [], children: [] }],
          });
    return { ...read, root: { ...read.root, children: shown === undefined ? [] : [shown] } };
  }

  /** Why the page in the window is not one of the task. Absent: it is, or the window has no page. */
  #pageProblem(window: UiNode): string | undefined {
    if (0 === this.#allowed.size) {
      return undefined;
    }
    const origin = originOf(pageOf(window)?.url);
    if (origin !== undefined && this.#allowed.has(origin)) {
      return undefined;
    }
    const app = this.subject().app;
    return `the task's window shows another page: ${app} shows a tab or a page that is not on ${[...this.#allowed].join(', ')}, and the realm never acts on a tab of the person`;
  }

  #keyed(read: UiRead, front: boolean): boolean {
    return read.keyWindow === this.#pinned.windowId && (!front || true === read.front);
  }

  async act(request: ActRequest): Promise<ActOutcome> {
    const app = this.subject().app;
    let full = await this.#inner.read();
    const tabWrong = await this.#tabProblem();
    const narrowed = this.#narrow(full, true, tabWrong);
    const refuse = (detail: string): ActOutcome => ({
      refused: ActRefusal.NOT_PINNED,
      detail,
      delivered: false,
      reachable: false,
      settled: true,
      before: narrowed,
      after: narrowed,
    });
    const window = this.#at === undefined ? undefined : full.root.children[this.#at];
    if (window === undefined) {
      return refuse(
        `the task's window is closed: ${app} has no window "${this.#pinned.title}" now`,
      );
    }
    const wrong = tabWrong ?? this.#pageProblem(window);
    if (wrong !== undefined) {
      return refuse(wrong);
    }
    const kind = request.kind;
    if (0 === request.target.path.length && !KEYBOARD.has(kind)) {
      return refuse(
        `the action goes to ${app} as a whole, and not to the task's window. Act on the window or on an element in it`,
      );
    }
    if (KEYBOARD.has(kind) || POINTER.has(kind)) {
      const front = POINTER.has(kind) || request.delivery === Delivery.FOREGROUND;
      if (!this.#keyed(full, front) && request.delivery === Delivery.FOREGROUND) {
        await this.#inner.act({
          target: { node: window, depth: 1, key: '', parentKey: undefined, path: [this.#at ?? 0] },
          kind: ActKind.RAISE,
          delivery: Delivery.FOREGROUND,
          budgetMs: request.budgetMs,
          watch: [],
          pin: this.#pin(),
        });
        full = await this.#inner.read();
        this.#narrow(full, true);
      }
      if (!this.#keyed(full, front) || this.#at === undefined) {
        const how =
          request.delivery === Delivery.FOREGROUND
            ? 'It was raised, and it did not come to the front'
            : 'Bring it to the front first: the action "focus" on the window, with args { foreground: true }';
        return refuse(
          `the task's window is not in front: ${app} shows another tab or window. Keys and the real pointer go to the window in front. ${how}`,
        );
      }
    }
    const inPage = this.#inPage(narrowed, request.target);
    const outcome = await this.#inner.act({
      ...request,
      target: { ...request.target, path: this.#real(request.target.path) },
      pin: this.#pin(),
    });
    if (outcome.refused === undefined && outcome.delivered && inPage && NAVIGATES.has(kind)) {
      this.#graceUntil = this.#now() + NAVIGATION_GRACE_MS;
    }
    return {
      ...outcome,
      before: this.#narrow(outcome.before, false),
      after: this.#narrow(outcome.after, false),
    };
  }

  /** True when the target is in the page of the window, and not a control of the browser. */
  #inPage(read: UiRead, target: Placed): boolean {
    const page = place(read.root).find((p) => p.node.role === UiRole.DOCUMENT);
    return page !== undefined && page.path.every((step, i) => step === target.path[i]);
  }

  /** A path of the narrowed tree, as a path of the whole application. */
  #real(path: readonly number[]): number[] {
    return 0 === path.length ? [] : [this.#at ?? -1, ...path.slice(1)];
  }

  reach(target: Placed): Promise<ReachAnswer> {
    return this.#inner.reach({ ...target, path: this.#real(target.path) });
  }

  async capture(how?: CaptureHow): Promise<Captured> {
    if (this.#inner.capture === undefined) {
      return { ok: false, reason: 'this realm takes no picture on this system' };
    }
    if (true === how?.screen || how?.window !== undefined) {
      return this.#inner.capture(how);
    }
    // The picture of the task's window, and not of the largest window of the application.
    const frame = (await this.read()).root.children[0]?.frame;
    return this.#inner.capture(frame === undefined ? how : { window: frame });
  }

  texts(path: string): Promise<readonly PictureText[] | undefined> {
    return this.#inner.texts?.(path) ?? Promise.resolve(undefined);
  }
}
