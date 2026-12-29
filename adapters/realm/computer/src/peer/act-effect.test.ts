import { describe, expect, it } from 'vitest';

import { ActKind, ActRefusal } from '../driver.js';
import type { ActOutcome, UiRead } from '../driver.js';
import { UiRole } from '../ui-node.js';
import { askedToQuit, refusalWords } from './act-effect.js';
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
