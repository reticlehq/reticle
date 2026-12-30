/**
 * What an action left that the realm can see, beside the elements: the pixels, the settings, the
 * clipboard and the disk. And the words for an action that did not run, or that ended with its
 * application: the agent reads them as the error of the action, so each one says what to do next.
 */
import { ActionType } from '@reticlehq/core';

import { ActKind, ActRefusal } from '../driver.js';
import type { ActOutcome, UiRead } from '../driver.js';
import { ChangeKind, effectOf } from '../effect.js';
import type { Change } from '../effect.js';
import { needsForeground } from './pointer.js';
import type { Seen } from './seen.js';
import { UiRole } from '../ui-node.js';
import type { UiNode } from '../ui-node.js';

/** The pixels in the answer: what changed, and what moved by itself and cannot be read. */
export function pixelEffect({ pixels }: ActOutcome): Record<string, number> {
  const moving = 0 < (pixels?.moving ?? 0) ? { pixelsMovingByItself: pixels?.moving ?? 0 } : {};
  return pixels === undefined ? {} : { pixelsChanged: pixels.changed, ...moving };
}

/**
 * Said with a press after which the realm saw no effect of any kind. "Dispatched" means that the
 * application took the call, and an application can take it and do nothing with it.
 */
export const NOTHING_SEEN_NOTE =
  'The press was sent, and nothing changed: not on the screen, not on disk, not in a setting, not on the clipboard. The control may do nothing here, or the application did not act on the press. Do not take the press for done. Read the window again, and give `until` with the consequence you expect.';

/**
 * A shortcut with a modifier, sent to the application alone, that changed nothing. A global
 * shortcut (one the system or an application listens for everywhere) sees only keys that go the
 * way a real key goes.
 */
export const BACKGROUND_SHORTCUT_NOTE =
  'The shortcut went to the application alone, and nothing changed. A global shortcut, which the system or an application listens for everywhere, sees only a real key. Press it again with args { foreground: true }. That takes the keyboard of the person for a moment.';

/** The looks after an action that showed no effect, and the time between two of them. */
const LATE_LOOKS = 6;
const LATE_LOOK_MS = 250;

/** The actions whose effect can come after the helper stopped its wait: a press, a click, a key. */
export const LATE_KINDS: ReadonlySet<ActKind> = new Set([
  ActKind.PRESS,
  ActKind.CLICK,
  ActKind.DBLCLICK,
  ActKind.KEY,
]);

/** Waits for `ms` milliseconds. A test gives a wait that returns at once. */
export type Sleep = (ms: number) => Promise<void>;
export const pause: Sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * The tree after an action that showed no effect, read again for a short time. The helper ends its
 * wait at the first quiet time after any change, and a change that is not an effect (a scroll bar,
 * a frame) ended it before a web view showed its new page. Returns the first read with a change,
 * once a later read agrees with it or the looks run out. Undefined: no read showed a change.
 */
export async function lateRead(
  read: () => Promise<UiRead>,
  changed: (root: UiNode) => boolean,
  sleep: Sleep,
): Promise<UiRead | undefined> {
  for (let look = 0; look < LATE_LOOKS; look += 1) {
    await sleep(LATE_LOOK_MS);
    const now = await read();
    if (changed(now.root)) {
      let last = now;
      for (let more = look + 1; more < LATE_LOOKS; more += 1) {
        await sleep(LATE_LOOK_MS);
        const next = await read();
        if (0 === effectOf(last.root, next.root).changes.length) {
          return next;
        }
        last = next;
      }
      return last;
    }
  }
  return undefined;
}

/**
 * The outcome of an action, with a later tree when the first one showed no effect and a later
 * read did. Only for the actions whose effect can come late.
 */
export async function withLateEffect(
  outcome: ActOutcome,
  kind: ActKind,
  restless: ReadonlySet<string>,
  read: () => Promise<UiRead>,
  sleep: Sleep,
): Promise<ActOutcome> {
  const before = outcome.before.root;
  const first = effectOf(before, outcome.after.root, restless);
  if (
    !LATE_KINDS.has(kind) ||
    true === outcome.appGone ||
    !sawNothing(outcome, first.changes.length + first.offScreen)
  ) {
    return outcome;
  }
  const later = await lateRead(
    read,
    (root) => effectOf(before, root, restless).changes.some((c) => c.ambient === undefined),
    sleep,
  );
  return later === undefined ? outcome : { ...outcome, after: later };
}

/** Applications that drop a click or a key that a program sends in the panes of permissions. */
const REFUSES_PROGRAM_INPUT: ReadonlySet<string> = new Set([
  'System Settings',
  'System Preferences',
]);

/**
 * The note for an action after which the realm saw nothing, or undefined. `given`: a known reason
 * of the application for a press with no effect.
 */
export function noEffectNote(
  app: string,
  kind: ActKind,
  outcome: ActOutcome,
  seen: number,
  given?: string,
  shortcutInBackground = false,
): string | undefined {
  if (true === outcome.appGone || !sawNothing(outcome, seen)) {
    return undefined;
  }
  // macOS drops a click from a program in Privacy & Security. It is no cover: say the real cause.
  if (REFUSES_PROGRAM_INPUT.has(app) && LATE_KINDS.has(kind)) {
    return `${app} can refuse a click or a key that a program sends: macOS does this in Privacy & Security and in other panes that change a permission. Nothing changed. Ask the person at the machine to do this step, then read the window again.`;
  }
  if (kind === ActKind.KEY) {
    return shortcutInBackground ? BACKGROUND_SHORTCUT_NOTE : NOTHING_SEEN_NOTE;
  }
  return kind === ActKind.PRESS ? (given ?? NOTHING_SEEN_NOTE) : undefined;
}

/** True when an action left nothing that this realm can see. */
export function sawNothing(outcome: ActOutcome, changesOnScreen: number): boolean {
  return (
    0 === changesOnScreen &&
    0 === (outcome.settingsChanged ?? []).length &&
    true !== outcome.clipboardChanged &&
    !((outcome.pixels?.changed ?? 0) > 0) &&
    0 === (outcome.bytesWritten ?? 0)
  );
}

/** The keys that quit an application, in lower case: Meta is the Command key of macOS. */
const QUIT_KEYS: ReadonlySet<string> = new Set(['meta+q', 'command+q', 'cmd+q']);
/** The name of the menu item that quits an application: "Quit" and the name of the application. */
const QUIT_ITEM = /^quit\b/i;

/** True when the action asks the application to quit: the quit shortcut, or the Quit menu item. */
export function askedToQuit(kind: ActKind, value: string | undefined, target: Seen): boolean {
  if (kind === ActKind.KEY) {
    return QUIT_KEYS.has((value ?? '').toLowerCase());
  }
  return target.node.role === UiRole.MENUITEM && QUIT_ITEM.test(target.node.name);
}

/** What the answer says when the application quit because the action asked it to. */
export function quitNote(app: string): string {
  return `${app} quit, as the action asked. Its session ends with it. To go on, open it again with reticle_open_realm.`;
}

/** The application of the window in front, as the helper names it in an unreachable detail. */
const FRONT_WINDOW = /front window: (.+?)(?: "|$)/;
/** The application of the element over the target, as the helper names it: `a AXGroup of Dia; …`. */
const COVER_APP = / of ([^;"]+?); front window:/;

/**
 * The error for an outcome, or undefined when the action ran. `quit`: the action asked the
 * application to quit, so an application that ended is the effect, not an error.
 */
export function refusalWords(
  outcome: ActOutcome,
  kind: ActKind,
  target: Seen,
  ref: string,
  app: string,
  quit = false,
): string | undefined {
  if (quit && true === outcome.appGone) {
    return undefined;
  }
  const what = `${target.node.role} "${target.node.name}"`;
  if (outcome.refused === ActRefusal.STALE) {
    return `ref '${ref}' no longer resolves to an element`;
  }
  if (outcome.refused === ActRefusal.NOT_PINNED) {
    const why = outcome.detail ?? "the task's window cannot be reached";
    const typed = outcome.typedBefore ?? 0;
    return typed > 0
      ? `${why}. The keys after the first ${String(typed)} characters were not sent.`
      : `${why}. No action was sent.`;
  }
  if (outcome.refused === ActRefusal.SYSTEM_DIALOG) {
    return `a dialog of the system is over ${what}: ${outcome.detail ?? 'a prompt'}. It waits for an answer from the person at the machine, and no action reaches ${app} under it. Ask the person to answer the dialog, then act again.`;
  }
  if (outcome.refused === ActRefusal.UNREACHABLE) {
    const over = outcome.detail ?? 'another view or window';
    // The window in front is of another application: the app is behind it, as after an open.
    const front = FRONT_WINDOW.exec(over)?.[1];
    // The app is in front, but a window of another app covers this point (#2830): no overlay of the
    // app is in the way, so allowOccluded is the wrong advice, and "<detail> is over it" read as if
    // the app's own window were.
    const cover = COVER_APP.exec(over)?.[1];
    if (front === app && cover !== undefined && cover !== app) {
      return `a person cannot reach ${what}: a window of ${cover} is over it, although ${app} is the front window. Move the window of ${cover}, or bring ${app} to the front: the action "focus" on its window, with args { foreground: true }. Then act again.`;
    }
    if (front !== undefined && front !== app) {
      return `a person cannot reach ${what}: ${over} is over it. ${app} is behind another application. Bring ${app} to the front first: the action "focus" on its window, with args { foreground: true }. Then act again.`;
    }
    return `a person cannot reach ${what}: ${over} is over it. If that window lets clicks through (an overlay that draws only), act again with args { allowOccluded: true }.`;
  }
  if (true === outcome.appGone) {
    return `${app} ended while the action on ${what} ran: it quit, or it crashed. The action can be the cause. Do not send it again before you know.`;
  }
  if (outcome.refused === ActRefusal.NO_KEYBOARD) {
    return `${app} did not keep the keyboard (${outcome.detail ?? 'no real key was sent'}): a real key goes to whatever application has the keyboard. Send the keys without the foreground, or bring the application to the front first with the action ${ActionType.FOCUS}.`;
  }
  if (outcome.refused === ActRefusal.PERSON_ACTIVE) {
    return `the person at the machine is using the keyboard or the pointer, so the realm did not take the pointer for ${what}. It waited five seconds. Try again when they are not typing, or do the step without the foreground.`;
  }
  if (outcome.refused === ActRefusal.NO_REAL_INPUT) {
    return `no real pointer or key was sent: ${outcome.detail ?? 'the desktop takes none from a program'}. Do the step without args.foreground, through the accessibility interface, or log in to an X session.`;
  }
  if (outcome.refused === ActRefusal.NEEDS_FOREGROUND) {
    return needsForeground(kind, app);
  }
  if (outcome.refused === ActRefusal.REACH_UNKNOWN) {
    return `could not tell if a person can reach ${what}: ${outcome.detail ?? 'the operating system did not answer'}. The menu bar of an application is on the screen only when the application is in front. Bring ${app} to the front, or use a control in its window.`;
  }
  // The application has no menu to give by name for this element. The real button can try.
  if (kind === ActKind.MENU && outcome.refused === undefined && !outcome.delivered) {
    return needsForeground('a right-click here', app);
  }
  if (outcome.refused !== undefined || !outcome.delivered) {
    // The driver's own words first: a driver that is not a desktop (a terminal) says why.
    return `${what} did not take the action: ${outcome.detail ?? outcome.refused ?? 'the operating system refused it'}.`;
  }
  return undefined;
}

/** At most this many lines of changed text in an act result; the rest is counted, not dropped silently. */
const MAX_CHANGED_TEXT = 5;
/** Marks that set the direction of text and print nothing: Calculator writes one before each digit. */
const BIDI_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const plain = (text: string): string => text.replace(BIDI_MARKS, '');

/**
 * The visible text an action changed, one `role: "before" → "after"` line each, for the act result
 * (#2846). Without it an act said only how many elements changed, and a model that pressed "8" for
 * "9" six times never saw the display read 23×18. A text given new words has a new key, so it is a
 * GONE and a NEW in the same place: the two are paired. A value that changed is said the same way.
 * Changes in a place that changes by itself are left out. More than MAX_CHANGED_TEXT lines are cut,
 * and `changedTextMore` says how many.
 */
export function changedText(changes: readonly Change[]): {
  changedText?: string[];
  changedTextMore?: number;
} {
  const acted = changes.filter((c) => true !== c.ambient);
  const goneList = acted.filter((c) => c.kind === ChangeKind.GONE);
  const gone = new Map(goneList.map((c) => [c.at, c]));
  // A text that moved as well (a right-aligned display grows to the left) has a new `at`: it is
  // paired when it is the only text of its role that went, and the only one that came, under its
  // parent. With two or more, which became which is a guess, so nothing is said.
  const only = (kind: ChangeKind, c: Change): Change[] =>
    acted.filter((o) => o.kind === kind && o.within === c.within && o.role === c.role);
  const movedFrom = (c: Change): Change | undefined => {
    const went = only(ChangeKind.GONE, c);
    return 1 === went.length && 1 === only(ChangeKind.NEW, c).length ? went[0] : undefined;
  };
  const lines: string[] = [];
  for (const c of acted) {
    if (c.kind === ChangeKind.DIFFERENT && c.value !== undefined) {
      lines.push(`${plain(c.element)}: "${plain(c.value[0])}" → "${plain(c.value[1])}"`);
    } else if (c.kind === ChangeKind.NEW) {
      const was = gone.get(c.at) ?? movedFrom(c);
      if (was !== undefined && was.role === c.role && was.name !== c.name) {
        lines.push(`${c.role}: "${plain(was.name)}" → "${plain(c.name)}"`);
      }
    }
  }
  if (0 === lines.length) {
    return {};
  }
  const more = lines.length - MAX_CHANGED_TEXT;
  return {
    changedText: lines.slice(0, MAX_CHANGED_TEXT),
    ...(more > 0 ? { changedTextMore: more } : {}),
  };
}
