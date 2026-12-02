import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { recordLease, stopLeaseRecording, type RecordingCast } from './lease-recording.js';

describe('recordLease: the blur rules reach the page', () => {
  it('sends recording.blur with every blur ask, and says how many it used', async () => {
    const root = await mkdtemp(join(tmpdir(), 'reticle-rec-'));
    const asked: unknown[] = [];
    const cast: RecordingCast = {
      start: () => Promise.resolve(true),
      stop: () => Promise.resolve(),
    };
    const answer = await recordLease(
      {
        sessionId: 'lease-1',
        cast,
        redact: (rules) => {
          asked.push(rules);
          return Promise.resolve({ fields: 0, shown: 0, rules: rules.length });
        },
        root,
        setting: { blur: ['.patient-name', 42] },
        now: () => 1,
      },
      true,
    );
    expect(answer).toMatchObject({ recording: { blurRules: 1, blurRulesIgnored: 1 } });
    expect(asked).toEqual([['.patient-name']]);
    await stopLeaseRecording('lease-1', undefined, () => 2);
    await rm(root, { recursive: true, force: true });
  });
});
