// #2818: the engine groups a step's writes by the act the page ran before it sent them. That only
// holds if the stamp is read when the request is SENT, not when its response comes back: a save of
// the first act whose response lands after the second act started is still the first act's save.
import { describe, expect, it, vi } from 'vitest';
import { ACT_SEQ_FIELD, EventType } from '@reticlehq/core';
import { installNetwork } from './network.js';
import { beginAct, currentAct } from './act-seq.js';
import type { Emit } from './types.js';
import { requireCapturedMethod } from '@/util/captured-method.js';

describe('act stamp on a request', () => {
  it('names the act that ran before the request was sent, even when it answers after the next act', async () => {
    const origFetch = requireCapturedMethod<typeof window.fetch>(window, 'fetch');
    let answer: (r: Response) => void = () => undefined;
    window.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const requests: Record<string, unknown>[] = [];
    const emit: Emit = (type, data) => {
      if (EventType.NET_REQUEST === type) {
        requests.push(data);
      }
    };
    const stop = installNetwork(emit);
    try {
      const first = beginAct();
      const sent = window.fetch('http://localhost:8787/api/save', { method: 'POST', body: '{}' });
      beginAct(); // the second act starts while the first act's save is still in flight
      answer({ status: 200, ok: true, statusText: 'OK', headers: new Headers() } as Response);
      await sent;
      await new Promise((r) => setTimeout(r, 0));
      expect(currentAct()).toBe(first + 1);
      expect(requests.at(-1)?.[ACT_SEQ_FIELD], 'stamped at send, not at the answer').toBe(first);
    } finally {
      stop();
      window.fetch = origFetch;
    }
  });
});
