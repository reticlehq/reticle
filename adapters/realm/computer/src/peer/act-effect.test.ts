import { describe, expect, it } from 'vitest';

import { ActKind, ActRefusal } from '../driver.js';
import type { ActOutcome, UiRead } from '../driver.js';
import { UiRole } from '../ui-node.js';
import { refusalWords } from './act-effect.js';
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
