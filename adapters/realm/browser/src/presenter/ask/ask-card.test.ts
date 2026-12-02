import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HumanControlKind } from '@reticlehq/core';
import { ASK_ATTR, AskCard, cardPosition, parseAskPush, type ControlIntent } from './ask-card.js';

let root: HTMLElement;
let sent: ControlIntent[];

function card(fillSecret?: (target: string, value: string) => boolean): AskCard {
  const c = new AskCard({
    emit: (intent) => sent.push(intent),
    ...(fillSecret ? { fillSecret } : {}),
  });
  c.mount(root, undefined);
  return c;
}

function buttons(): HTMLButtonElement[] {
  return [...root.querySelectorAll<HTMLButtonElement>('button')];
}

function press(label: string): void {
  const b = buttons().find((x) => x.textContent?.includes(label));
  if (b === undefined) {
    throw new Error(`no button ${label}`);
  }
  b.click();
}

beforeEach(() => {
  root = document.createElement('div');
  root.setAttribute('data-reticle-overlay', '');
  document.body.append(root);
  sent = [];
});

afterEach(() => {
  root.remove();
});

describe('AskCard: the agent asks, the person answers where they look', () => {
  it('draws nothing for a push that is not a valid ask', () => {
    const c = card();
    c.show({ askId: 'ask-1', kind: 'choice', question: 'q', options: ['only one'] });
    expect(root.querySelector(`[${ASK_ATTR}]`)).toBeNull();
    expect(parseAskPush({ kind: 'text', question: 'no id' })).toBeUndefined();
  });

  it('answers a choice with the label the person picked, and closes', () => {
    const c = card();
    c.show({
      askId: 'ask-2',
      kind: 'choice',
      question: 'Which Delete?',
      options: ['In the row', 'Account'],
    });
    expect(c.showing()).toBe('ask-2');
    press('Account');
    expect(sent).toEqual([{ kind: HumanControlKind.ANSWER, askId: 'ask-2', value: ['Account'] }]);
    expect(c.showing()).toBeUndefined();
  });

  it('picks an option with its number key', () => {
    const c = card();
    c.show({ askId: 'ask-3', kind: 'choice', question: 'q', options: ['A', 'B', 'C'] });
    const el = root.querySelector<HTMLElement>(`[${ASK_ATTR}]`);
    el?.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
    expect(sent[0]).toMatchObject({ askId: 'ask-3', value: ['C'] });
  });

  it('collects several options for a multi and sends them on Done', () => {
    const c = card();
    c.show({
      askId: 'ask-4',
      kind: 'multi',
      question: 'Browsers?',
      options: ['Chrome', 'Safari', 'Firefox'],
    });
    press('Chrome');
    press('Firefox');
    press('Done');
    expect(sent[0]).toMatchObject({ askId: 'ask-4', value: ['Chrome', 'Firefox'] });
  });

  it('sends allow or deny for a confirm', () => {
    const c = card();
    c.show({
      askId: 'ask-5',
      kind: 'confirm',
      question: 'Send 312 invoices?',
      why: 'It cannot be undone',
    });
    expect(root.textContent).toContain('It cannot be undone');
    press('Deny');
    expect(sent[0]).toMatchObject({ askId: 'ask-5', value: 'deny' });
  });

  it('sends the typed text for a text ask', () => {
    const c = card();
    c.show({ askId: 'ask-6', kind: 'text', question: 'Which email?' });
    const input = root.querySelector('input');
    if (null === input) {
      throw new Error('no input');
    }
    input.value = 'qa@yourco.dev';
    press('Send');
    expect(sent[0]).toMatchObject({ askId: 'ask-6', value: 'qa@yourco.dev' });
  });

  it('fills a secret in the page and sends only that it was filled, never the value', () => {
    const filled: string[] = [];
    const c = card((target, value) => {
      filled.push(`${target}=${value}`);
      return true;
    });
    c.show({ askId: 'ask-7', kind: 'secret', question: '2FA code', target: 'e12' });
    const input = root.querySelector('input');
    if (null === input) {
      throw new Error('no input');
    }
    expect(input.type).toBe('password');
    input.value = '482913';
    press('Fill');
    expect(filled).toEqual(['e12=482913']);
    expect(sent).toEqual([{ kind: HumanControlKind.ANSWER, askId: 'ask-7', text: 'filled' }]);
    expect(JSON.stringify(sent)).not.toContain('482913');
  });

  it('lets the person skip any ask', () => {
    const c = card();
    c.show({ askId: 'ask-8', kind: 'text', question: 'q' });
    press('Skip');
    expect(sent[0]).toEqual({ kind: HumanControlKind.ANSWER, askId: 'ask-8', skipped: true });
  });

  it('replaces the card when a new ask arrives', () => {
    const c = card();
    c.show({ askId: 'ask-a', kind: 'text', question: 'first' });
    c.show({ askId: 'ask-b', kind: 'text', question: 'second' });
    expect(root.querySelectorAll(`[${ASK_ATTR}]`)).toHaveLength(1);
    expect(c.showing()).toBe('ask-b');
  });
});

describe('cardPosition', () => {
  const viewport = { width: 1200, height: 800 };
  const size = { width: 340, height: 220 };

  it('sits beside a visible pointer', () => {
    expect(cardPosition({ right: 300, bottom: 200, visible: true }, viewport, size)).toEqual({
      left: 306,
      top: 206,
    });
  });

  it('stays inside the window near the right and bottom edges', () => {
    const at = cardPosition({ right: 1190, bottom: 790, visible: true }, viewport, size);
    expect(at.left + size.width).toBeLessThanOrEqual(viewport.width);
    expect(at.top + size.height).toBeLessThanOrEqual(viewport.height);
  });

  it('goes above the bottom-right corner when no pointer shows', () => {
    expect(cardPosition(undefined, viewport, size)).toEqual({ left: 844, top: 508 });
  });

  // Seen in a live run: the agent yielded, the HUD panel opened at the bottom right, and the card
  // sat under it with its question cut off.
  it('moves left of the HUD when it would sit under it', () => {
    const hud = { left: 900, top: 180, right: 1180, bottom: 780 };
    const at = cardPosition(undefined, viewport, size, hud);
    expect(at.left + size.width).toBeLessThanOrEqual(hud.left);
    expect(at.top).toBe(508);
  });

  it('goes above the HUD when there is no room to its left', () => {
    const hud = { left: 100, top: 600, right: 1180, bottom: 780 };
    const at = cardPosition(undefined, viewport, size, hud);
    expect(at.top + size.height).toBeLessThanOrEqual(hud.top);
  });

  it('stays where it is when the HUD is elsewhere', () => {
    const hud = { left: 20, top: 20, right: 200, bottom: 100 };
    expect(cardPosition(undefined, viewport, size, hud)).toEqual({ left: 844, top: 508 });
  });
});
