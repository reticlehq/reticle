import { describe, expect, it } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import { recordingCompletedOf } from './recording-completed.js';

const released = {
  released: true,
  leased: 0,
  recording: {
    dir: '/Users/someone/app/.reticle/recordings/lease-1-1796',
    frames: 52,
    chapters: 4,
    dropped: { overCap: 0, unconfirmed: 3, throttled: 239 },
    redacted: { fields: 1, shown: 3, rules: 2 },
  },
};

describe('recording_completed: what a recording kept and hid, as counts', () => {
  it('is read off a release that stopped a recording', () => {
    expect(recordingCompletedOf(ReticleTool.LEASE_RELEASE, released)).toEqual({
      frames: 52,
      droppedOverCap: 0,
      droppedUnconfirmed: 3,
      droppedThrottled: 239,
      blurredFields: 1,
      blurredShown: 3,
      blurredByRules: 2,
      chapters: 4,
      video: false,
    });
  });

  it('never carries the folder, which names a person and a project', () => {
    expect(JSON.stringify(recordingCompletedOf(ReticleTool.LEASE_RELEASE, released))).not.toContain(
      'someone',
    );
  });

  it('is read under the merged name an agent calls, too', () => {
    expect(recordingCompletedOf(ReticleTool.LEASE, released)).toMatchObject({ frames: 52 });
  });

  it('an acquire, whose recording has no frames yet, sends nothing', () => {
    const acquired = { sessionId: 'l1', recording: { dir: '/x', blurRules: 0 } };
    expect(recordingCompletedOf(ReticleTool.LEASE, acquired)).toBeUndefined();
  });

  it('is read off a session end that stopped a recording too', () => {
    const ended = { ended: true, leaseReleased: true, recording: released.recording };
    expect(recordingCompletedOf(ReticleTool.END_SESSION, ended)).toMatchObject({ frames: 52 });
  });

  it('a release with no recording, or another tool, sends nothing', () => {
    expect(
      recordingCompletedOf(ReticleTool.LEASE_RELEASE, { released: true, leased: 0 }),
    ).toBeUndefined();
    expect(recordingCompletedOf(ReticleTool.ASSERT, released)).toBeUndefined();
  });
});
