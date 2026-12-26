import { MCP_MESSAGE_PATH, MCP_SSE_PATH } from '@reticlehq/core';
import { describePresence, type PortPresence } from '@/command/daemon/binding/port-presence.js';
import { EXPECT_FLAG } from './cli-parse-grammar.js';

const MSG_NO_SESSION =
  'No app connected: Reticle drove the URL but no @reticlehq/browser session dialed back.\n' +
  '  Make sure the SDK is in the build and reticle.connect() runs on the preview page' +
  ' (for a non-localhost preview: allowNonLocalhost + a pairing token).';

/** A `--timeout` under this is likely a count of seconds, so the message names the unit. */
const SHORT_TIMEOUT_MS = 1000;

/** Why no session connected. A short timeout also says that the unit is milliseconds. */
export function noSessionMessage(timeoutMs: number): string {
  if (timeoutMs >= SHORT_TIMEOUT_MS) {
    return MSG_NO_SESSION;
  }
  return (
    `${MSG_NO_SESSION}\n  The wait was ${String(timeoutMs)} ms: the timeout is in milliseconds. ` +
    'Use --timeout 60000 to wait 60 seconds.'
  );
}

/**
 * What `--expect` is answered with when the port is not serving a daemon.
 *
 * It used to be answered with nothing at all. The predicate was read only inside the daemon branch,
 * so on a free or foreign port the flag was dropped without a word and the command carried on into
 * the saved-flows path — where it reported, accurately and about something else entirely, that there
 * were no saved flows to verify. Byte-identical output to the same command with no `--expect` on it.
 *
 * That is the documented recovery for a client that never loaded the `reticle_*` tools, so it failed
 * for the people with no other route to a verdict, and it failed in the one way they could not
 * diagnose: the refusal they got was true.
 */
export function expectNeedsDaemonMessage(
  port: number,
  presence: PortPresence,
  portState?: string,
): string {
  return (
    `${EXPECT_FLAG} asks the Reticle daemon that already owns port ${String(port)} for the ` +
    'verdict — it binds nothing and launches nothing, which is what lets it answer while the port ' +
    `is busy. Right now ${portState ?? describePresence(presence, port)}.\n\n` +
    '  The predicate did not run, and nothing was proved.\n\n' +
    '  • Start a daemon on that port, pointed at the app, then re-run this command: ' +
    `npx @reticlehq/server serve --port ${String(port)} --drive <url>\n` +
    `  • Or drop ${EXPECT_FLAG}, and verify drives the url itself and replays your saved flows — ` +
    'a different question, and it proves nothing about your predicate.\n\n' +
    `  • Once that daemon is running, you can also drive its HTTP MCP transport for anything ` +
    `${EXPECT_FLAG} cannot do — click, fill, press (${MCP_SSE_PATH}, then ${MCP_MESSAGE_PATH}). ` +
    'See https://docs.reticle.sh/http-transport.md.'
  );
}
