import { describe, expect, it } from 'vitest';

import { ActKind, ActRefusal } from '../driver.js';
import type { ActOutcome, UiRead } from '../driver.js';
import { UiRole } from '../ui-node.js';
import { askedToQuit, changedText, refusalWords } from './act-effect.js';
import { ChangeKind } from '../effect.js';
import type { Change } from '../effect.js';
import type { Seen } from './seen.js';

const EMPTY: UiRead = {
  root: { role: UiRole.WINDOW, name: 'Reticle', states: [], children: [] },
  unread: 0,
  unmapped: [],
};

const target: Seen = {
  node: { role: UiRole.BUTTON, name: 'Drop here', states: [], children: [] },
  depth: 1,
  path: [0],
  key: 'button:Drop here',
  parentKey: undefined,
  visible: true,
  dialog: '',
};

function outcome(more: Partial<ActOutcome>): ActOutcome {
  return {
    delivered: false,
    reachable: false,
    settled: true,
    before: EMPTY,
    after: EMPTY,
    ...more,
  };
}

describe('the words of a refused action', () => {
  // A platform task opened TextEdit behind Visual Studio Code. The click was refused with only the
  // allowOccluded hint, the planner tried a full-screen arrange, which macOS refused, and gave up.
  it('says to bring the app to the front when the window over it is of another app', () => {
    const words = refusalWords(
      outcome({
        refused: ActRefusal.UNREACHABLE,
        detail: 'a AXScrollArea of Code; front window: Visual Studio Code',
      }),
      ActKind.CLICK,
      target,
      'e62',
      'TextEdit',
    );
    expect(words).toContain('"focus"');
    expect(words).toContain('{ foreground: true }');
    expect(words).not.toContain('allowOccluded');
  });

  // #2830: Reticle Desktop was the front window, and a Dia window covered its text field. The words
  // read "a AXGroup of Dia; front window: Reticle \"Reticle\" is over it" and offered allowOccluded,
  // as if Reticle's own window were in the way.
  it('names the app whose window covers the target, even when the target app is the front window', () => {
    const words = refusalWords(
      outcome({
        refused: ActRefusal.UNREACHABLE,
        detail: 'a AXGroup of Dia; front window: Reticle "Reticle"',
      }),
      ActKind.CLICK,
      target,
      'e21',
      'Reticle',
    );
    expect(words).toContain('a window of Dia is over it');
    expect(words).toContain('"focus"');
    expect(words).not.toContain('allowOccluded');
    expect(words).not.toContain('front window:');
  });

  it('keeps the allowOccluded hint when the window over it is of the same app', () => {
    const words = refusalWords(
      outcome({
        refused: ActRefusal.UNREACHABLE,
        detail: 'sheet "Save" in window "Untitled" of TextEdit; front window: TextEdit "Untitled"',
      }),
      ActKind.CLICK,
      target,
      'e62',
      'TextEdit',
    );
    expect(words).toContain('allowOccluded');
  });

  // Five drags onto a target under a privacy prompt of macOS were "dispatched" and did nothing.
  // The prompt waited for the person. The refusal names it, and does not offer allowOccluded.
  it('names a dialog of macOS over the target, and says that it waits for the person', () => {
    const words = refusalWords(
      outcome({
        refused: ActRefusal.SYSTEM_DIALOG,
        detail: 'UserNotificationCenter "reticle-desktop would like to access files"',
      }),
      ActKind.DRAG,
      target,
      'e4',
      'Reticle',
    );
    expect(words).toContain('UserNotificationCenter "reticle-desktop would like to access files"');
    expect(words).toContain('person at the machine');
    expect(words).not.toContain('allowOccluded');
  });
});

describe('an action that asks the application to quit', () => {
  const item = (name: string): Seen => ({
    ...target,
    node: { role: UiRole.MENUITEM, name, states: [], children: [] },
  });
  it('is the quit shortcut, or the Quit item of the menu', () => {
    expect(askedToQuit(ActKind.KEY, 'Meta+q', target)).toBe(true);
    expect(askedToQuit(ActKind.KEY, 'Meta+w', target)).toBe(false);
    expect(askedToQuit(ActKind.PRESS, undefined, item('Quit Reticle'))).toBe(true);
    expect(askedToQuit(ActKind.PRESS, undefined, item('Quick Look'))).toBe(false);
    expect(askedToQuit(ActKind.PRESS, undefined, target)).toBe(false);
  });

  it('ends with its application and is not an error', () => {
    const quit = outcome({ delivered: true, appGone: true });
    expect(refusalWords(quit, ActKind.KEY, target, '', 'Reticle', true)).toBeUndefined();
    expect(refusalWords(quit, ActKind.CLICK, target, 'e4', 'Reticle', false)).toContain(
      'Reticle ended while the action',
    );
  });
});

// A pinned tab that the person switched to in the middle of a text: the helper stops typing at
// once. The keys before the switch were sent, and the answer must not say that none were.
describe('refusalWords for a pinned session', () => {
  it('says that no action was sent when the helper refused before the action', () => {
    const words = refusalWords(
      outcome({ refused: ActRefusal.NOT_PINNED, detail: "the task's window shows another tab" }),
      ActKind.PRESS,
      target,
      'e1',
      'Dia',
    );
    expect(words).toBe("the task's window shows another tab. No action was sent.");
  });

  it('does not say that nothing was sent when the typing stopped part of the way', () => {
    const words = refusalWords(
      outcome({
        refused: ActRefusal.NOT_PINNED,
        detail: "the task's window shows another tab. It stopped after 3 of 9 characters",
        typedBefore: 3,
      }),
      ActKind.TYPE,
      target,
      'e1',
      'Dia',
    );
    expect(words).toContain('It stopped after 3 of 9 characters');
    expect(words).not.toContain('No action was sent');
  });
});

// #2846: Calculator, "23 times 19". The model pressed "8" six times for "9", and each act result said
// only `domMutatedWithin: 2`. It never saw the display read 23×18, 23×188 … and gave up. An act result
// now names the visible text that changed, so a wrong press shows in the first answer.
describe('the text an action changed', () => {
  const change = (more: Partial<Change>): Change => ({
    kind: ChangeKind.NEW,
    element: 'text',
    role: 'text',
    name: '',
    within: 'win',
    at: 'win/text@0,0',
    ...more,
  });

  it('pairs the words that went with the words that came in the same place', () => {
    const said = changedText([
      change({ kind: ChangeKind.GONE, name: '‎23‎×‎1' }),
      change({ kind: ChangeKind.NEW, name: '‎23‎×‎18' }),
    ]);
    expect(said.changedText).toEqual(['text: "23×1" → "23×18"']);
    expect(said.changedTextMore).toBeUndefined();
  });

  // Seen in Reticle Desktop: Calculator's display is right-aligned, so each digit moves its left
  // corner, the GONE and the NEW had different `at`, and the digit presses reported nothing.
  it('pairs a text that moved when it is the only one that went and came under its parent', () => {
    const said = changedText([
      change({ kind: ChangeKind.GONE, name: '\u200e23', within: 'edit', at: 'edit/text@200,40' }),
      change({ kind: ChangeKind.NEW, name: '\u200e231', within: 'edit', at: 'edit/text@180,40' }),
    ]);
    expect(said.changedText).toEqual(['text: "23" → "231"']);
    // Two texts came and went under one parent: which became which is a guess, so none is said.
    const two = changedText([
      change({ kind: ChangeKind.GONE, name: 'a', within: 'list', at: 'list/text@0,0' }),
      change({ kind: ChangeKind.GONE, name: 'b', within: 'list', at: 'list/text@0,20' }),
      change({ kind: ChangeKind.NEW, name: 'c', within: 'list', at: 'list/text@0,40' }),
      change({ kind: ChangeKind.NEW, name: 'd', within: 'list', at: 'list/text@0,60' }),
    ]);
    expect(two.changedText).toBeUndefined();
  });

  it('names a changed value, leaves out what changes by itself, and says how many it cut', () => {
    const field = change({
      kind: ChangeKind.DIFFERENT,
      element: 'textbox "To"',
      role: 'textbox',
      value: ['', 'ana@example.com'],
    });
    const clock = change({
      kind: ChangeKind.DIFFERENT,
      element: 'text "12:00"',
      value: ['12:00', '12:01'],
      ambient: true,
    });
    expect(changedText([field, clock]).changedText).toEqual([
      'textbox "To": "" → "ana@example.com"',
    ]);
    const many = Array.from({ length: 8 }, (_, i) =>
      change({
        kind: ChangeKind.DIFFERENT,
        element: `text "${String(i)}"`,
        value: [String(i), `${String(i)}!`],
      }),
    );
    const cut = changedText(many);
    expect(cut.changedText).toHaveLength(5);
    expect(cut.changedTextMore).toBe(3);
  });
});
