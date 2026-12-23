/**
 * The session keeps what HELLO said about error bodies (#2129), so a body clause on a failed
 * status is refused only on a page that does not keep those bodies.
 */
import { describe, expect, it } from 'vitest';
import { bodyClauseRefusal } from '@reticlehq/engine/evidence/body-capture-remedy.js';
import { Bridge } from './bridge.js';
import { FakeBrowser, waitUntil } from './bridge.test-harness.js';

const EXPECTED_400 = {
  kind: 'net',
  urlContains: '/api/orders',
  status: 400,
  bodyMatches: { error: 'invalid' },
};

describe('a body clause on an expected failure, judged from the handshake', () => {
  it.each([
    { captureErrorBodies: true, refused: false },
    { captureErrorBodies: false, refused: true },
  ])(
    'captureErrorBodies $captureErrorBodies: refused is $refused',
    async ({ captureErrorBodies, refused }) => {
      const bridge = new Bridge({ port: 0 });
      const port = await bridge.ready;
      const browser = new FakeBrowser(port, 'error-bodies');
      await browser.open({ captureBodies: false, captureErrorBodies });
      await waitUntil(() => 1 === bridge.sessions.count());

      const session = bridge.sessions.get('error-bodies');
      expect(session).toBeDefined();
      expect(bodyClauseRefusal(EXPECTED_400, session ?? {}) !== undefined).toBe(refused);
      browser.close();
      await bridge.close();
    },
  );
});
