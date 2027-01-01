/**
 * Stop in Reticle's window ends the task in progress, and nothing more.
 *
 * Stop in an earlier release wrote ~/.reticle/computer.stopped and refuse every join after it, until somebody
 * deleted that hidden file in a terminal. Nothing on the screen said so: the realm's process (and
 * its window) ended with the Stop, and the sentence went to a log the person never sees. A person
 * who pressed Stop once was locked out of the computer realm, and the agent was told not to help.
 */
import { describe, expect, it } from 'vitest';
import { attachPlan, clearLegacyStop, withAskAgain, withOwnerLimits } from './attach.js';

const plan = () => {
  const made = attachPlan(['--app', 'Notes'], {}, '/home', () => undefined);
  if ('error' in made) {
    throw new Error(made.error);
  }
  return made;
};

describe('Stop in the window of Reticle', () => {
  it('does not block the next join', () => {
    expect(withOwnerLimits(plan(), undefined)).not.toHaveProperty('error');
  });

  it('frees a person whom an old stop file locks out, at the next join', () => {
    const removed: string[] = [];
    const stopFile = '/home/.reticle/computer.stopped';
    expect(
      clearLegacyStop(stopFile, { exists: () => true, remove: (path) => removed.push(path) }),
    ).toBe(true);
    expect(removed).toEqual([stopFile]);
    expect(clearLegacyStop(stopFile, { exists: () => false, remove: () => undefined })).toBe(false);
  });
});

/**
 * The person chose: Stop in an app that is on the allowed list ends the task, and the next open of
 * that app asks once more on the screen. The mark is a file of its own, and the list is not changed.
 */
describe('Stop marks the app to ask again', () => {
  it('adds the app once, and keeps the apps already marked', () => {
    expect(JSON.parse(withAskAgain('Dia', undefined))).toEqual({ apps: ['Dia'] });
    expect(JSON.parse(withAskAgain('Dia', '{"apps":["Mail"]}'))).toEqual({ apps: ['Mail', 'Dia'] });
    expect(JSON.parse(withAskAgain('dia', '{"apps":["Dia"]}'))).toEqual({ apps: ['Dia'] });
  });

  it('starts a new list when the file is not a list', () => {
    expect(JSON.parse(withAskAgain('Dia', 'not json'))).toEqual({ apps: ['Dia'] });
  });
});
