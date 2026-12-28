import { isLoopbackHostname } from '@reticlehq/core';
import { storedPairingToken } from '@/portal/bridge/pairing-token.js';
import { resolveProbeHost } from './probe-host.js';

/**
 * The headers that let a local client in on a daemon bound beyond loopback.
 *
 * The daemon trusts a loopback peer and asks any other for the pairing token. A client that dials
 * `RETICLE_HOST=<network address>` is not a loopback peer, even on the same machine. The token goes
 * only to that configured host, and never to a loopback port, where a stranger may be listening.
 */
export function daemonAuthHeaders(host: string = resolveProbeHost()): { authorization?: string } {
  if (host !== resolveProbeHost() || isLoopbackHostname(host)) {
    return {};
  }
  const token = storedPairingToken();
  return token === undefined ? {} : { authorization: `Bearer ${token}` };
}
