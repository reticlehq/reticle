import { describe, expect, it } from 'vitest';
import { DriveMode, DriveTarget, parseDriveSpec } from '@reticlehq/core';
import { COMPUTER_NEEDS_PLATFORM, prepareDrive, type DriveTargetPorts } from './drive-target.js';

const ports = (): DriveTargetPorts & { opened: string[]; picked: number } => {
  const state = { opened: [] as string[], picked: 0 };
  return {
    ...state,
    pickTab: () => {
      state.picked += 1;
      return Promise.resolve('tab-1');
    },
    open: (url) => {
      state.opened.push(url);
      return Promise.resolve('lease-1');
    },
    tuneHud: () => Promise.resolve(),
    sleep: () => Promise.resolve(),
    get opened() {
      return state.opened;
    },
    get picked() {
      return state.picked;
    },
  };
};

/*
 * Seen from Reticle Desktop: "Open Granola, copy the last meeting, and give it to Claude Desktop in the
 * Adaptral project chat" was answered "I cannot control Claude Desktop". A platform drive could only
 * run in a browser tab. The task is in the person's own apps, which the computer realm reaches.
 */
describe('a drive in the apps of the person’s computer', () => {
  it('is read from a spec', () => {
    const parsed = parseDriveSpec({ target: 'computer', mode: 'platform' });
    expect(parsed.spec).toMatchObject({ target: DriveTarget.COMPUTER, mode: DriveMode.PLATFORM });
    expect(parsed.ignored).toEqual([]);
  });

  it('takes no tab and opens no browser, and the platform decides its steps', async () => {
    const p = ports();
    const prepared = await prepareDrive(
      { target: DriveTarget.COMPUTER, mode: DriveMode.PLATFORM },
      'http://localhost:5173',
      p,
    );
    expect(prepared).toMatchObject({
      sessionId: undefined,
      applied: { target: DriveTarget.COMPUTER, mode: DriveMode.PLATFORM },
    });
    expect(prepared.refusal).toBeUndefined();
    expect(p.opened).toEqual([]);
    expect(p.picked).toBe(0);
  });

  it('is refused when this machine would have to plan it itself', async () => {
    const prepared = await prepareDrive(
      { target: DriveTarget.COMPUTER, mode: DriveMode.LOCAL },
      undefined,
      ports(),
    );
    expect(prepared.sessionId).toBeNull();
    expect(prepared.refusal).toBe(COMPUTER_NEEDS_PLATFORM);
  });
});
