// Driving Reticle Desktop through the computer realm (2026-12-27), three refusals that the realm
// wrote itself, each naming the cause and the next step, came back with the "may be a defect in
// Reticle ... call reticle_session { action: "feedback" }" ask. An agent then files a false report.
import { describe, expect, it } from 'vitest';
import { recoveryFor } from './error-recovery.js';

const LIVE = [
  'application "Reticle" did not take the action: no window of the application is minimized, in full screen or away: nothing to restore. To bring a window that is behind other applications to the front, use the action focus with args { foreground: true }.',
  'a person cannot reach textbox "Tell Reticle what to do": a AXScrollArea of Finder; front window: Finder is over it. Reticle is behind another application. Bring Reticle to the front first: the action "focus" on its window, with args { foreground: true }. Then act again.',
  // #2830: another app's window covers the target while the target's app is the front window.
  'a person cannot reach textbox "Tell Reticle what to do": a window of Dia is over it, although Reticle is the front window. Move the window of Dia, or bring Reticle to the front: the action "focus" on its window, with args { foreground: true }. Then act again.',
  'the computer realm does not have the action scrollIntoView. It has: click, fill, type, press, clear, check, uncheck, submit, dblclick, hover, drag, focus, scroll, select, window.',
  'textbox "Tell Reticle what to do" did not take the value: it holds "Open “Hi”", not "Open \\"Hi\\"". The realm set the value, then typed it.',
];

describe('a refusal the computer realm wrote is recognized as ours', () => {
  it.each(LIVE)('has a recovery: %s', (message) => {
    expect(recoveryFor(message)).toBeDefined();
  });

  it('tells the agent that a changed value can be the system changing the text', () => {
    expect(recoveryFor(LIVE[4] ?? '')).toMatch(/capital|quote/i);
  });
});
