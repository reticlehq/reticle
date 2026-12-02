import { describe, expect, it } from 'vitest';
import { RECORDING_MANIFEST_VERSION, readRecordingManifest } from './recording.js';

const good = {
  version: RECORDING_MANIFEST_VERSION,
  startedAt: 1000,
  endedAt: 9000,
  frames: [{ file: 'frame-000001.jpg', at: 1200 }],
  dropped: { overCap: 0, unconfirmed: 3, throttled: 40 },
  redacted: { fields: 1, shown: 2, rules: 0 },
  chapters: [
    { at: 1100, tool: 'reticle_act', action: 'click' },
    { at: 1500, tool: 'reticle_navigate' },
  ],
};

describe('the recording manifest: one schema for the daemon that writes it and the platform that reads it', () => {
  it('reads a manifest the daemon wrote', () => {
    expect(readRecordingManifest(JSON.parse(JSON.stringify(good)))).toEqual(good);
  });

  it('refuses a manifest that would hide its loss or point outside its folder', () => {
    const { dropped: _dropped, ...noLoss } = good;
    expect(readRecordingManifest(noLoss)).toBeUndefined();
    expect(
      readRecordingManifest({ ...good, frames: [{ file: '../../etc/passwd', at: 1 }] }),
    ).toBeUndefined();
  });

  it('refuses a version it does not know, rather than guess at it', () => {
    expect(readRecordingManifest({ ...good, version: 2 })).toBeUndefined();
  });
});
