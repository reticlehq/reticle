// The Notes chrome: the person pins notes on the page for the agent. The presenter owns when notes
// mode is on; this wires the buttons, the count and the copy to the annotator.
import type { Annotator, AnnotatorChrome, AnnotationItem } from '@/review/annotator.js';
import { nativeSetTimeout } from '@/timers/native/native-timers.js';
import {
  CLEAR_MARKS_ATTR,
  COPY_MARKS_ATTR,
  MARKERS_BTN_ATTR,
  MARKS_ROW_ATTR,
  MARK_COUNT_ATTR,
} from './presenter-config.js';
import { getPresenterSettings, statusTheme } from './presenter-settings.js';

/** How long the copy button shows it worked. */
const COPIED_FLASH_MS = 1600;

export interface NotesHost {
  /** Bring the Notes view forward. */
  openNotes(): void;
  /** Repaint the list of notes. */
  paint(items: readonly AnnotationItem[]): void;
}

/** Wire the Notes buttons, count and copy under `root` to the annotator. */
export function wireNotes(root: HTMLElement, annotator: Annotator, host: NotesHost): void {
  const markers = root.querySelector(`[${MARKERS_BTN_ATTR}]`);
  const clear = root.querySelector(`[${CLEAR_MARKS_ATTR}]`);
  const count = root.querySelector(`[${MARK_COUNT_ATTR}]`);
  const copy = root.querySelector(`[${COPY_MARKS_ATTR}]`);
  const row = root.querySelector(`[${MARKS_ROW_ATTR}]`);
  const chrome: AnnotatorChrome = {};
  if (row instanceof HTMLElement) {
    chrome.copyRow = row;
  }
  // The first note brings the Notes page forward, where the list, copy and clear live. It used to
  // open the chat, which pulled somebody adding several notes off the page they were working in.
  let marks = annotator.markCount;
  chrome.onCount = (n) => {
    if (0 === marks && n > 0) {
      host.openNotes();
    }
    marks = n;
  };
  chrome.onMarksChange = (items) => host.paint(items);
  if (copy instanceof HTMLElement) {
    copy.addEventListener('click', (e) => {
      e.stopPropagation();
      copyMarks(annotator, copy);
    });
  }
  if (markers instanceof HTMLElement) {
    chrome.markersBtn = markers;
  }
  if (clear instanceof HTMLElement) {
    chrome.clearBtn = clear;
  }
  if (count instanceof HTMLElement) {
    chrome.countEl = count;
  }
  annotator.attachChrome(chrome);
  annotator.setAccent(statusTheme(getPresenterSettings().statusThemeId).active);
}
/** Copy every mark as a prompt, flash the button, and honour "Clear on copy/send". */
function copyMarks(annotator: Annotator, btn: HTMLElement): void {
  const text = annotator.agentPrompt(window.location.href);
  void navigator.clipboard?.writeText(text).catch(() => undefined);
  btn.setAttribute('data-copied', '1');
  nativeSetTimeout(() => btn.removeAttribute('data-copied'), COPIED_FLASH_MS);
  if (getPresenterSettings().clearOnCopy) {
    annotator.clearAll();
  }
}
