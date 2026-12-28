// An agent saw the gate fail with only `flow_invalid_name` (#2784). The gate blocks on a
// flow it cannot read, on purpose, so the message must say what a valid name is and what to do.
import { describe, expect, it } from 'vitest';
import { FlowErrorCode } from '@reticlehq/core';
import type { FlowStore } from './flows.js';
import { readFlowsIn } from './flow-store-for-session.js';

describe('readFlowsIn', () => {
  it('names the allowed form and the rename for a flow whose name is invalid', async () => {
    const store = {
      list: () => Promise.resolve(['proposal.upload']),
      load: () => Promise.resolve({ ok: false, code: FlowErrorCode.INVALID_NAME }),
    } as unknown as FlowStore;
    const { unreadable } = await readFlowsIn(store, undefined);
    expect(unreadable).toHaveLength(1);
    expect(unreadable[0]?.error).toMatch(/letters, digits/);
    expect(unreadable[0]?.error).toMatch(/rename/i);
  });
});
