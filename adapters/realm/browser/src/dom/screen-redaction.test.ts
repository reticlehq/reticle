import { afterEach, describe, expect, it } from 'vitest';
import {
  BLUR_ATTR,
  ScreenRedaction,
  RedactionLayer,
  screenRedact,
  shownPrivateKind,
} from './screen-redaction.js';

/**
 * Values planted in a page. Each one must end under a blur; the control text must not. A recording
 * of a run must never hold a typed secret, and must not hold the private data a page shows.
 */
const PLANTED = {
  typed: 'hunter2-planted',
  otp: '482913',
  card: '4111 1111 1111 1111',
  email: 'ada.lovelace@example.com',
  phone: '+44 20 7946 0958',
  iban: 'GB82 WEST 1234 5698 7654 32',
} as const;
const CONTROL = 'Deploy finished in 12 s, build 4021';

function page(): void {
  document.body.innerHTML = `
    <form>
      <input id="pw" type="password" value="${PLANTED.typed}">
      <input id="otp" autocomplete="one-time-code" value="${PLANTED.otp}">
      <input id="plain" value="Ada">
    </form>
    <table><tr>
      <td id="card">${PLANTED.card}</td>
      <td id="email">Contact: ${PLANTED.email}</td>
      <td id="phone">${PLANTED.phone}</td>
      <td id="iban">${PLANTED.iban}</td>
    </tr></table>
    <p id="control">${CONTROL}</p>
    <div id="rule" class="patient-name">Grace Hopper</div>`;
}

const blurred = (): string[] =>
  [...document.querySelectorAll(`[${BLUR_ATTR}]`)].map((el) => el.id).sort();

let active: ScreenRedaction | undefined;
afterEach(() => {
  active?.stop();
  active = undefined;
  document.body.innerHTML = '';
});

describe('shownPrivateKind: text a page shows that is private', () => {
  it('names each planted kind', () => {
    expect(shownPrivateKind(PLANTED.card)).toBe('card');
    expect(shownPrivateKind(`mail ${PLANTED.email}`)).toBe('email');
    expect(shownPrivateKind(PLANTED.phone)).toBe('phone');
    expect(shownPrivateKind(PLANTED.iban)).toBe('iban');
  });

  it('leaves ordinary text, an id and a timestamp alone', () => {
    expect(shownPrivateKind(CONTROL)).toBeUndefined();
    expect(shownPrivateKind('order 1234567890123')).toBeUndefined(); // fails Luhn
    expect(shownPrivateKind('at 1764633600000')).toBeUndefined();
  });
});

describe('ScreenRedaction: every private thing on the page is blurred before a frame is taken', () => {
  it('blurs each planted value, by layer, and not the control', () => {
    page();
    active = new ScreenRedaction({ rules: ['.patient-name'] });
    const counts = active.start(document);
    expect(blurred()).toEqual(['card', 'email', 'iban', 'otp', 'phone', 'pw', 'rule']);
    expect(counts).toEqual({
      [RedactionLayer.FIELDS]: 2,
      [RedactionLayer.SHOWN]: 4,
      [RedactionLayer.RULES]: 1,
    });
  });

  it('no planted value is left in an element without a blur', () => {
    page();
    active = new ScreenRedaction({ rules: ['.patient-name'] });
    active.start(document);
    for (const value of Object.values(PLANTED)) {
      const holders = [...document.querySelectorAll('body *')].filter(
        (el) =>
          0 === el.children.length &&
          ((el as HTMLInputElement).value === value || (el.textContent ?? '').includes(value)),
      );
      expect(holders.length, value).toBeGreaterThan(0);
      for (const el of holders) {
        expect(el.closest(`[${BLUR_ATTR}]`), value).not.toBeNull();
      }
    }
  });

  it('blurs private data that appears after the recording started', async () => {
    document.body.innerHTML = '<div id="list"></div>';
    active = new ScreenRedaction();
    active.start(document);
    const row = document.createElement('span');
    row.id = 'late';
    row.textContent = PLANTED.email;
    document.getElementById('list')?.append(row);
    await Promise.resolve();
    expect(blurred()).toContain('late');
  });

  it('stop takes every blur away and says how many it held', () => {
    page();
    active = new ScreenRedaction();
    active.start(document);
    active.stop();
    expect(blurred()).toEqual([]);
  });

  it('installs one stylesheet that blurs the marked elements, and removes it on stop', () => {
    page();
    active = new ScreenRedaction();
    active.start(document);
    const sheet = [...document.querySelectorAll('style')].map((s) => s.textContent).join('');
    expect(sheet).toContain(`[${BLUR_ATTR}]`);
    expect(sheet).toContain('blur(');
    active.stop();
    expect(document.querySelectorAll('style')).toHaveLength(0);
  });
});

describe('screenRedact: the screen_redact command', () => {
  it('turns the blur on with rules, answers the counts, and turns it off', () => {
    page();
    expect(screenRedact({ on: true, rules: ['.patient-name'] })).toEqual({
      fields: 2,
      shown: 4,
      rules: 1,
    });
    expect(blurred()).toContain('rule');
    expect(screenRedact({ on: false })).toEqual({ fields: 2, shown: 4, rules: 1 });
    expect(blurred()).toEqual([]);
  });

  it('a second on replaces the first, so rules never pile up', () => {
    page();
    screenRedact({ on: true, rules: ['.patient-name'] });
    expect(screenRedact({ on: true })).toMatchObject({ rules: 0 });
    expect(blurred()).not.toContain('rule');
    screenRedact({ on: false });
  });

  it('drops a selector the page cannot parse, and keeps the rest', () => {
    page();
    expect(screenRedact({ on: true, rules: ['td[', '.patient-name'] })).toMatchObject({ rules: 1 });
    screenRedact({ on: false });
  });

  it('ignores a rule that is not text, and an off with nothing on', () => {
    page();
    expect(screenRedact({ on: true, rules: [42, '.patient-name'] })).toMatchObject({ rules: 1 });
    screenRedact({ on: false });
    expect(screenRedact({ on: false })).toEqual({ fields: 0, shown: 0, rules: 0 });
  });
});
