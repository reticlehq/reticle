/**
 * What the page says when its websocket never opened.
 *
 * Pulled out of the connect path so it is a pure string function with a test on its CLAIMS rather
 * than a template inlined in a warn call. The rule it exists to hold: report what this page observed
 * and what it could not determine, never a cause. See unreachable-message.test.ts.
 */

import { UNREACHABLE_NOTICE_PREFIX } from '@reticlehq/core/page';

const BROWSER_HINT =
  'Some browsers block ws:// connections from HTTPS pages. ' +
  'Chrome may ask for Local Network Access when a non-loopback page connects to localhost. ' +
  'Allow it only for trusted sites. ' +
  'A new lease can request it with `permissions: ["local-network-access"]`.';

/**
 * The page tried, failed, and cannot see why. Names the address and the attempt count, refuses to
 * diagnose the daemon, and lists the checks in the order that actually resolves the ambiguity.
 */
export function unreachableMessage(url: string, attempts: number): string {
  return (
    `${UNREACHABLE_NOTICE_PREFIX}${url}. ${String(attempts)} attempts, all ` +
    `failed. That is everything the page can see: from inside the browser it cannot tell a daemon ` +
    `that is not there from one it is not allowed to reach, so this is not evidence about the ` +
    `daemon. What answers it: run \`npx @reticlehq/server status\` to see whether one is listening ` +
    `and on which port. If your app runs in a container, devcontainer or WSL, the daemon is on a ` +
    `different host, so point the page at it: RETICLE_PORT or reticle({ port }) with the Vite ` +
    `plugin, reticle.connect({ url }) by hand. ${BROWSER_HINT} Still retrying…`
  );
}

/**
 * What the HUD's status row says, in words a first-time user can act on.
 *
 * Still no diagnosis: the page cannot tell a stopped daemon from an unreachable one, so it says it
 * cannot reach Reticle and names the two commands that settle it. The url and attempt count stay on
 * hover, from `unreachableMessage`.
 */
export const UNREACHABLE_HEADLINE =
  "Can't reach Reticle from this page. Run reticle status to check, or reticle serve to start it.";
