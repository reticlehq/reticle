/**
 * The `paste` action: a `paste` event that carries `clipboardData` (#2285).
 *
 * No action sent a paste event, so an agent that had to paste tab-separated text into a spreadsheet
 * grid opened a second browser to send it. jsdom has no `DataTransfer` and no `ClipboardEvent`, so
 * this file installs a small `DataTransfer`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionType, PasteRefusal } from '@reticlehq/core';
import { executeAction } from './actions.js';
import { refs } from '@/dom/addressing/refs.js';

/** The part of `DataTransfer` that a paste handler reads. */
class FakeDataTransfer {
  readonly #data = new Map<string, string>();
  get types(): string[] {
    return Array.from(this.#data.keys());
  }
  setData(type: string, data: string): void {
    this.#data.set(type, data);
  }
  getData(type: string): string {
    return this.#data.get(type) ?? '';
  }
}

/** What a paste listener receives: the event and its clipboard data. */
interface PasteSeen {
  event: Event;
  data: FakeDataTransfer | null;
}

/** Record each paste event that reaches `target`. */
function recordPastes(target: EventTarget): PasteSeen[] {
  const seen: PasteSeen[] = [];
  target.addEventListener('paste', (event) => {
    const data: unknown = (event as ClipboardEvent).clipboardData;
    seen.push({ event, data: data instanceof FakeDataTransfer ? data : null });
  });
  return seen;
}

/** A focusable element that is not a field, as a grid cell is. */
function cell(): HTMLElement {
  document.body.innerHTML = '<div tabindex="0" id="cell"></div>';
  return document.getElementById('cell') as HTMLElement;
}

beforeEach(() => {
  vi.stubGlobal('DataTransfer', FakeDataTransfer);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('paste', () => {
  it('pastes tab-separated text into a grid that reads clipboardData', async () => {
    document.body.innerHTML =
      '<div role="grid"><div role="row">' +
      '<div role="gridcell" tabindex="0" id="a1"></div><div role="gridcell" id="b1"></div>' +
      '</div></div>';
    const a1 = document.getElementById('a1') as HTMLElement;
    const b1 = document.getElementById('b1') as HTMLElement;
    a1.addEventListener('paste', (event) => {
      const text = event.clipboardData?.getData('text/plain') ?? '';
      const [first = '', second = ''] = text.split('\t');
      a1.textContent = first;
      b1.textContent = second;
      event.preventDefault();
    });

    const res = await executeAction(refs.refFor(a1), ActionType.PASTE, { text: 'a\tb' });

    expect(a1.textContent).toBe('a');
    expect(b1.textContent).toBe('b');
    expect(res.effect.defaultPrevented).toBe(true);
  });
  it('sends one bubbling, cancelable paste event with the text under text/plain', async () => {
    const target = cell();
    const atDocument = recordPastes(document);

    await executeAction(refs.refFor(target), ActionType.PASTE, { text: 'a	b' });

    expect(atDocument).toHaveLength(1);
    const [only] = atDocument;
    expect(only?.event.type).toBe('paste');
    expect(only?.event.bubbles).toBe(true);
    expect(only?.event.cancelable).toBe(true);
    expect(only?.event.target).toBe(target);
    expect(only?.data?.types).toEqual(['text/plain']);
    expect(only?.data?.getData('text/plain')).toBe('a	b');
  });

  it('puts the text under the MIME type that args.type names', async () => {
    const target = cell();
    const seen = recordPastes(target);

    await executeAction(refs.refFor(target), ActionType.PASTE, {
      text: '<b>a</b>',
      type: 'text/html',
    });

    expect(seen[0]?.data?.types).toEqual(['text/html']);
    expect(seen[0]?.data?.getData('text/html')).toBe('<b>a</b>');
  });

  it('sends an empty text, because a person can paste an empty clipboard', async () => {
    const target = cell();
    const seen = recordPastes(target);

    await executeAction(refs.refFor(target), ActionType.PASTE, { text: '' });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.data?.getData('text/plain')).toBe('');
  });

  it('refuses a paste with no text and sends no event', async () => {
    const target = cell();
    const seen = recordPastes(document);

    await expect(executeAction(refs.refFor(target), ActionType.PASTE, {})).rejects.toThrow(
      PasteRefusal.TEXT_REQUIRED,
    );
    expect(seen).toHaveLength(0);
  });

  it('refuses a type that is not a non-empty string and sends no event', async () => {
    const target = cell();
    const seen = recordPastes(document);

    await expect(
      executeAction(refs.refFor(target), ActionType.PASTE, { text: 'a', type: '' }),
    ).rejects.toThrow(PasteRefusal.TYPE_INVALID);
    await expect(
      executeAction(refs.refFor(target), ActionType.PASTE, { text: 'a', type: 42 }),
    ).rejects.toThrow(PasteRefusal.TYPE_INVALID);
    expect(seen).toHaveLength(0);
  });

  it('refuses when the engine has no DataTransfer, instead of a paste with no data', async () => {
    vi.stubGlobal('DataTransfer', undefined);
    const target = cell();
    const seen = recordPastes(document);

    await expect(
      executeAction(refs.refFor(target), ActionType.PASTE, { text: 'a' }),
    ).rejects.toThrow(PasteRefusal.NO_DATA_TRANSFER);
    expect(seen).toHaveLength(0);
  });
  /**
   * A real paste goes to the focused element. Many grids keep focus in a hidden textarea inside the
   * grid and read the paste there. An event sent to the grid itself never reaches a listener on that
   * textarea, because an event travels only up from its target.
   */
  it('sends the paste to the focused element inside the target', async () => {
    document.body.innerHTML =
      '<div role="grid" id="grid"><textarea id="sink"></textarea><div role="gridcell">x</div></div>';
    const grid = document.getElementById('grid') as HTMLElement;
    const sink = document.getElementById('sink') as HTMLTextAreaElement;
    sink.focus();
    const seen = recordPastes(sink);
    sink.addEventListener('paste', (event) => {
      event.preventDefault();
    });

    await executeAction(refs.refFor(grid), ActionType.PASTE, { text: 'a	b' });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.event.target).toBe(sink);
  });

  it('focuses the target first when focus is outside it, as a person clicks a cell first', async () => {
    document.body.innerHTML = '<input id="search" /><div tabindex="0" id="cell"></div>';
    const search = document.getElementById('search') as HTMLInputElement;
    const target = document.getElementById('cell') as HTMLElement;
    search.focus();
    const seen = recordPastes(document);

    await executeAction(refs.refFor(target), ActionType.PASTE, { text: 'a' });

    expect(document.activeElement).toBe(target);
    expect(seen[0]?.event.target).toBe(target);
  });
  /**
   * A synthetic event runs no default action. Without the insert, a paste into a plain field with no
   * handler reported `valueChanged: false`, where a person sees the text in the field.
   */
  it('inserts the text at the caret of a field when no handler cancels the paste', async () => {
    document.body.innerHTML = '<input id="field" value="ab" />';
    const field = document.getElementById('field') as HTMLInputElement;
    field.focus();
    field.setSelectionRange(1, 1);
    const onInput = vi.fn();
    field.addEventListener('input', onInput);

    const res = await executeAction(refs.refFor(field), ActionType.PASTE, { text: 'X' });

    expect(field.value).toBe('aXb');
    expect(field.selectionStart).toBe(2);
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(res.effect.valueChanged).toBe(true);
    expect(res.effect.defaultPrevented).toBe(false);
  });

  /**
   * A browser announces a paste with a cancelable `beforeinput` of type `insertFromPaste`. An app
   * that blocks paste there (a confirm-password field) kept nothing, but the action wrote the text
   * anyway and reported `valueChanged: true`: a paste the app refused read as a paste that landed.
   */
  it('inserts nothing when the app cancels the insertFromPaste beforeinput', async () => {
    document.body.innerHTML = '<input id="field" value="ab" />';
    const field = document.getElementById('field') as HTMLInputElement;
    const kinds: string[] = [];
    field.addEventListener('beforeinput', (event) => {
      kinds.push(event.inputType);
      if ('insertFromPaste' === event.inputType) {
        event.preventDefault();
      }
    });
    const onInput = vi.fn();
    field.addEventListener('input', onInput);

    const res = await executeAction(refs.refFor(field), ActionType.PASTE, { text: 'X' });

    expect(kinds).toEqual(['insertFromPaste']);
    expect(field.value).toBe('ab');
    expect(onInput).not.toHaveBeenCalled();
    expect(res.effect.valueChanged).toBe(false);
  });

  it('marks the input event of a paste with inputType insertFromPaste', async () => {
    document.body.innerHTML = '<input id="field" value="" />';
    const field = document.getElementById('field') as HTMLInputElement;
    const kinds: string[] = [];
    field.addEventListener('input', (event) => {
      kinds.push((event as InputEvent).inputType);
    });

    await executeAction(refs.refFor(field), ActionType.PASTE, { text: 'X' });

    expect(kinds).toEqual(['insertFromPaste']);
  });

  /**
   * A browser cuts a paste to the room that `maxlength` leaves. The action wrote the whole text past
   * the limit, a value no person could make, and did not say that anything was cut.
   */
  it('cuts a paste to the room that maxlength leaves, and reports how much it cut', async () => {
    document.body.innerHTML = '<input id="field" value="ab" maxlength="5" />';
    const field = document.getElementById('field') as HTMLInputElement;
    field.focus();
    field.setSelectionRange(2, 2);

    const res = await executeAction(refs.refFor(field), ActionType.PASTE, { text: '12345' });

    expect(field.value).toBe('ab123');
    expect(res.effect.pasteTruncated).toBe(2);
  });

  it('reports no cut when the paste fits in maxlength', async () => {
    document.body.innerHTML = '<textarea id="field" maxlength="5">ab</textarea>';
    const field = document.getElementById('field') as HTMLTextAreaElement;
    field.focus();
    field.setSelectionRange(0, 2);

    const res = await executeAction(refs.refFor(field), ActionType.PASTE, { text: '12345' });

    expect(field.value).toBe('12345');
    expect(res.effect.pasteTruncated).toBeUndefined();
  });

  it('replaces the selected text of a field', async () => {
    document.body.innerHTML = '<textarea id="field">one two</textarea>';
    const field = document.getElementById('field') as HTMLTextAreaElement;
    field.focus();
    field.setSelectionRange(4, 7);

    await executeAction(refs.refFor(field), ActionType.PASTE, { text: '2' });

    expect(field.value).toBe('one 2');
  });

  it('leaves the field alone when a handler cancels the paste', async () => {
    document.body.innerHTML = '<input id="field" value="ab" />';
    const field = document.getElementById('field') as HTMLInputElement;
    field.addEventListener('paste', (event) => {
      event.preventDefault();
    });

    const res = await executeAction(refs.refFor(field), ActionType.PASTE, { text: 'X' });

    expect(field.value).toBe('ab');
    expect(res.effect.defaultPrevented).toBe(true);
    expect(res.effect.valueChanged).toBe(false);
  });

  it('inserts no markup into a field: only text/plain gets the default insert', async () => {
    document.body.innerHTML = '<input id="field" value="" />';
    const field = document.getElementById('field') as HTMLInputElement;

    await executeAction(refs.refFor(field), ActionType.PASTE, {
      text: '<b>a</b>',
      type: 'text/html',
    });

    expect(field.value).toBe('');
  });

  /** A grid that reads its hidden textarea after the browser inserts the paste there. */
  it('inserts into the focused hidden textarea of a grid that does not cancel the paste', async () => {
    document.body.innerHTML = '<div role="grid" id="grid"><textarea id="sink"></textarea></div>';
    const grid = document.getElementById('grid') as HTMLElement;
    const sink = document.getElementById('sink') as HTMLTextAreaElement;
    sink.focus();

    await executeAction(refs.refFor(grid), ActionType.PASTE, { text: 'a	b' });

    expect(sink.value).toBe('a	b');
  });

  it('inserts the text into a contenteditable when no handler cancels the paste', async () => {
    document.body.innerHTML = '<div contenteditable="true" id="editor">hi</div>';
    const editor = document.getElementById('editor') as HTMLElement;
    // A paste goes in at the caret, so put the caret after "hi", as a click there would.
    editor.focus();
    const end = document.createRange();
    end.selectNodeContents(editor);
    end.collapse(false);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(end);

    const res = await executeAction(refs.refFor(editor), ActionType.PASTE, { text: ' there' });

    expect(editor.textContent).toBe('hi there');
    expect(res.effect.valueChanged).toBe(true);
  });

  it('changes nothing on an element that is not editable and has no handler', async () => {
    const target = cell();
    target.textContent = 'x';

    const res = await executeAction(refs.refFor(target), ActionType.PASTE, { text: 'a' });

    expect(target.textContent).toBe('x');
    expect(res.effect.defaultPrevented).toBe(false);
  });

  /** A checkbox is an <input>, but it holds no text: a browser pastes nothing into it. */
  it('does not write the text into an input that holds no text, such as a checkbox', async () => {
    document.body.innerHTML = '<input type="checkbox" id="box" />';
    const box = document.getElementById('box') as HTMLInputElement;

    await executeAction(refs.refFor(box), ActionType.PASTE, { text: 'a' });

    expect(box.value).toBe('on');
  });

  /** A browser sends a paste to a readonly field and inserts nothing, so the action does the same. */
  it('sends the paste to a readonly field but inserts nothing', async () => {
    document.body.innerHTML = '<input id="field" value="ab" readonly />';
    const field = document.getElementById('field') as HTMLInputElement;
    const seen = recordPastes(field);

    const res = await executeAction(refs.refFor(field), ActionType.PASTE, { text: 'X' });

    expect(seen).toHaveLength(1);
    expect(field.value).toBe('ab');
    expect(res.effect.valueChanged).toBe(false);
  });

  /**
   * A person cannot paste into a disabled field. The refusal reads `cannot paste a disabled <input>`,
   * the form that error recovery answers with its not-editable hint.
   */
  it('refuses a disabled field and sends no event', async () => {
    document.body.innerHTML = '<input id="field" disabled />';
    const field = document.getElementById('field') as HTMLInputElement;
    const seen = recordPastes(document);

    await expect(
      executeAction(refs.refFor(field), ActionType.PASTE, { text: 'a' }),
    ).rejects.toThrow(/^cannot paste a disabled <input>/);
    expect(seen).toHaveLength(0);
  });
});
