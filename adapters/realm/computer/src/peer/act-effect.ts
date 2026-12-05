/**
 * What an action left that the realm can see, beside the elements: the pixels, the settings, the
 * clipboard and the disk. And the words for an action that did not run, or that ended with its
 * application: the agent reads them as the error of the action, so each one says what to do next.
 */
import { ActionType } from '@reticlehq/core';

import { ActKind, ActRefusal } from '../driver.js';
import type { ActOutcome } from '../driver.js';
import { needsForeground } from './pointer.js';
import type { Seen } from './seen.js';

/** The pixels in the answer: what changed, and what moved by itself and cannot be read. */
export function pixelEffect({ pixels }: ActOutcome): Record<string, number> {
  const moving = 0 < (pixels?.moving ?? 0) ? { pixelsMovingByItself: pixels?.moving ?? 0 } : {};
  return pixels === undefined ? {} : { pixelsChanged: pixels.changed, ...moving };
}

/** True when an action left nothing that this realm can see. */
export function sawNothing(outcome: ActOutcome, changesOnScreen: number): boolean {
  return (
    0 === changesOnScreen &&
    0 === (outcome.settingsChanged ?? []).length &&
    true !== outcome.clipboardChanged &&
    !((outcome.pixels?.changed ?? 0) > 0) &&
    0 === (outcome.bytesWritten ?? 0)
  );
}

/** The error for an outcome, or undefined when the action ran. */
export function refusalWords(
  outcome: ActOutcome,
  kind: ActKind,
  target: Seen,
  ref: string,
  app: string,
): string | undefined {
  const what = `${target.node.role} "${target.node.name}"`;
  if (outcome.refused === ActRefusal.STALE) {
    return `ref '${ref}' no longer resolves to an element`;
  }
  if (outcome.refused === ActRefusal.SYSTEM_DIALOG) {
    return `a dialog of the system is over ${what}: ${outcome.detail ?? 'a prompt'}. It waits for an answer from the person at the machine, and no action reaches ${app} under it. Ask the person to answer the dialog, then act again.`;
  }
  if (outcome.refused === ActRefusal.UNREACHABLE) {
    return `a person cannot reach ${what}: ${outcome.detail ?? 'another view or window'} is over it. If that window lets clicks through (an overlay that draws only), act again with args { allowOccluded: true }.`;
  }
  if (true === outcome.appGone) {
    return `${app} ended while the action on ${what} ran: it quit, or it crashed. The action can be the cause. Do not send it again before you know.`;
  }
  if (outcome.refused === ActRefusal.NO_KEYBOARD) {
    return `${app} did not keep the keyboard (${outcome.detail ?? 'no real key was sent'}): a real key goes to whatever application has the keyboard. Send the keys without the foreground, or bring the application to the front first with the action ${ActionType.FOCUS}.`;
  }
  if (outcome.refused === ActRefusal.PERSON_ACTIVE) {
    return `the person at the machine is using the keyboard or the pointer, so the realm did not take the pointer for ${what}. It waited five seconds. Try again when they are not typing, or do the step without the foreground.`;
  }
  if (outcome.refused === ActRefusal.NO_REAL_INPUT) {
    return `no real pointer or key was sent: ${outcome.detail ?? 'the desktop takes none from a program'}. Do the step without args.foreground, through the accessibility interface, or log in to an X session.`;
  }
  if (outcome.refused === ActRefusal.NEEDS_FOREGROUND) {
    return needsForeground(kind, app);
  }
  if (outcome.refused === ActRefusal.REACH_UNKNOWN) {
    return `could not tell if a person can reach ${what}: ${outcome.detail ?? 'the operating system did not answer'}. The menu bar of an application is on the screen only when the application is in front. Bring ${app} to the front, or use a control in its window.`;
  }
  // The application has no menu to give by name for this element. The real button can try.
  if (kind === ActKind.MENU && outcome.refused === undefined && !outcome.delivered) {
    return needsForeground('a right-click here', app);
  }
  if (outcome.refused !== undefined || !outcome.delivered) {
    // The driver's own words first: a driver that is not a desktop (a terminal) says why.
    return `${what} did not take the action: ${outcome.detail ?? outcome.refused ?? 'the operating system refused it'}.`;
  }
  return undefined;
}
