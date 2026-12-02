import { describe, expect, it } from 'vitest';
import { HumanControlKind, type HumanControlData } from '@reticlehq/core';
import { rememberAskOwner, resetAskOwners } from './ask-owners.js';
import { routePanelControl } from './panel-control.js';

function sessions(...ids: string[]) {
  const got: Record<string, HumanControlData[]> = {};
  const list = ids.map((id) => ({
    id,
    applyHumanControl: (data: HumanControlData) => {
      (got[id] ??= []).push(data);
    },
  }));
  return { list, got };
}

describe('a control from the panel reaches the session it is for', () => {
  it('a pause goes to the session the panel names', () => {
    const { list, got } = sessions('page', 'other');
    expect(routePanelControl(list, { kind: HumanControlKind.PAUSE }, 'page')).toEqual({
      applied: true,
      sessionId: 'page',
    });
    expect(got['page']).toEqual([{ kind: HumanControlKind.PAUSE }]);
    expect(got['other']).toBeUndefined();
  });

  it('an answer goes to the session that asked, whatever the panel names', () => {
    resetAskOwners();
    rememberAskOwner('a1', 'other');
    const { list, got } = sessions('page', 'other');
    const answer = { kind: HumanControlKind.ANSWER, askId: 'a1', value: ['Yearly'] };
    expect(routePanelControl(list, answer, 'page')).toMatchObject({ sessionId: 'other' });
    expect(got['other']).toEqual([answer]);
  });

  it('refuses rather than guesses when it cannot tell which session', () => {
    const { list, got } = sessions('page', 'other');
    expect(routePanelControl(list, { kind: HumanControlKind.END }, undefined)).toMatchObject({
      applied: false,
    });
    expect(routePanelControl(list, { kind: HumanControlKind.END }, 'gone')).toMatchObject({
      applied: false,
    });
    expect(got).toEqual({});
  });
});
