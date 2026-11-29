import { DEFAULT_PASTE_TYPE, PasteArg, PasteRefusal } from '@reticlehq/core/page';
import { type ActionTarget, isActionTarget, isInput, isTextArea } from '@/dom/realm.js';
import { assertEditable, isRichText, setNativeValue } from './value-input.js';
import { hasEditContext, insertTextInto } from './insert-text.js';

/**
 * The `paste` action (#2285): a `paste` event that carries `clipboardData`, as a person's Ctrl+V
 * sends one.
 *
 * A spreadsheet grid reads tab-separated text from `event.clipboardData`, and no other action could
 * send that event. Everything this action needs lives in this module, so the dispatcher pays for a
 * one-line dynamic import, and a page that never pastes downloads none of it.
 *
 * Returns the paste event's `defaultPrevented`. `true` means the app handled the paste itself, which
 * is the success path for a grid or a rich-text editor.
 */
export function paste(el: ActionTarget, args: Record<string, unknown>): boolean {
  const text = args[PasteArg.TEXT];
  if ('string' !== typeof text) {
    throw new Error(PasteRefusal.TEXT_REQUIRED);
  }
  const type = pasteType(args[PasteArg.TYPE]);
  if ((isInput(el) || isTextArea(el)) && el.disabled) {
    // A person cannot paste into a disabled field. `assertEditable` checks disabled first, and its
    // `cannot paste a disabled <input>` is the form that error recovery reads as not editable. A
    // readonly field is not refused: a browser sends it the paste and inserts nothing.
    assertEditable(el, 'paste');
  }
  if ('function' !== typeof globalThis.DataTransfer) {
    throw new Error(PasteRefusal.NO_DATA_TRANSFER);
  }
  const data = new DataTransfer();
  data.setData(type, text);
  const target = pasteTarget(el);
  if (!target.dispatchEvent(pasteEvent(data))) {
    return true;
  }
  if (DEFAULT_PASTE_TYPE === type.toLowerCase()) {
    insertPlainText(target, text);
  }
  return false;
}

/** The input types that hold text a person can paste into. A checkbox or a file input holds none. */
const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
]);

/**
 * The browser's default action for a plain-text paste that no handler cancelled.
 *
 * A synthetic event runs no default action. Without this insert, a paste into a plain field with no
 * handler reported `valueChanged: false`, where a person sees the text in the field. A readonly
 * field gets no insert, as in a browser. An EditContext editor takes a paste only through its own
 * handler, so it gets no insert either. An element that is not editable gets nothing.
 */
function insertPlainText(target: ActionTarget, text: string): void {
  if (isTextArea(target) || (isInput(target) && TEXT_INPUT_TYPES.has(target.type))) {
    if (!target.readOnly) {
      insertIntoField(target, text);
    }
    return;
  }
  if (isRichText(target) && !hasEditContext(target)) {
    insertTextInto(target, text);
  }
}

/** Replace the field's selection with `text` and put the caret after it. */
function insertIntoField(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  // `selectionStart` is null on an input type with no selection (email, number): append there.
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  setNativeValue(field, field.value.slice(0, start) + text + field.value.slice(end));
  if (null !== field.selectionStart) {
    // Clamped: a single-line input strips line breaks from its value, so the value can be shorter.
    const caret = Math.min(start + text.length, field.value.length);
    field.setSelectionRange(caret, caret);
  }
}

/**
 * Where a person's paste lands: the focused element. When focus is already inside the target, the
 * paste goes there. Many grids keep focus in a hidden textarea inside the grid and read the paste
 * from it. Otherwise the target is focused first, as a person clicks a cell before they paste.
 */
function pasteTarget(el: ActionTarget): ActionTarget {
  const doc = el.ownerDocument;
  if (!el.contains(doc.activeElement)) {
    el.focus();
  }
  const active = doc.activeElement;
  if (null !== active && el.contains(active) && isActionTarget(active)) {
    return active;
  }
  return el;
}

/** The MIME type to paste under: `args.type`, or `text/plain` when it is absent. */
function pasteType(raw: unknown): string {
  if (undefined === raw) {
    return DEFAULT_PASTE_TYPE;
  }
  if ('string' !== typeof raw || 0 === raw.length) {
    throw new Error(PasteRefusal.TYPE_INVALID);
  }
  return raw;
}

/**
 * A bubbling, cancelable `paste` event that carries `data`.
 *
 * A `ClipboardEvent` built with `clipboardData` where the engine has one. An engine that ignores
 * that init field, or that has no `ClipboardEvent` (jsdom), gets a plain `Event`, and `data` is set
 * on the event itself, so a handler reads `event.clipboardData` in every engine.
 */
function pasteEvent(data: DataTransfer): Event {
  const init = { bubbles: true, cancelable: true, composed: true };
  const event =
    'function' === typeof globalThis.ClipboardEvent
      ? new ClipboardEvent('paste', { ...init, clipboardData: data })
      : new Event('paste', init);
  if (!('clipboardData' in event) || event.clipboardData !== data) {
    Object.defineProperty(event, 'clipboardData', { value: data });
  }
  return event;
}
