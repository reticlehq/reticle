import { isLocalPage, isOpaqueOrigin } from '@reticlehq/core';
import { normalizeOrigin } from './origin-follow.js';

/**
 * Whether an app's OWN SDK on `origin` could connect to this daemon: a local page, an opaque origin
 * (a desktop webview, judged by its token), or an origin in the allow-list. The bridge applies the
 * same rule at the handshake. Two things that admit a page do not count here: a lease's single-use
 * nonce admits the lease's reader, not an app, and the follow policy never lets a new origin START
 * a session. A lease asks this to skip a connect wait that nothing could end (#2148).
 */
export function appOriginMayDial(
  origin: string,
  allowedOrigins: readonly string[] | undefined,
): boolean {
  const normalized = normalizeOrigin(origin);
  if (null === normalized || isOpaqueOrigin(normalized)) {
    return true;
  }
  if ((allowedOrigins ?? []).some((entry) => normalizeOrigin(entry) === normalized)) {
    return true;
  }
  const url = new URL(normalized);
  return isLocalPage(url.protocol, url.hostname);
}
