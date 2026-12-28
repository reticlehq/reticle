import { LOOPBACK_HOST, ReticleEnv } from '@reticlehq/core';
import { IPV6_LOOPBACK } from './loopback-alias.js';

const IPV4_WILDCARD = '0.0.0.0';
const IPV6_WILDCARD = '::';

/**
 * Resolve the host address that local probes should dial for the daemon.
 *
 * The daemon binds `RETICLE_HOST` when set, and `127.0.0.1` otherwise. Probing `127.0.0.1`
 * unconditionally misses a daemon bound to `::1` or another interface.
 */
export function resolveProbeHost(
  envHost: string | undefined = process.env[ReticleEnv.HOST],
): string {
  const trimmed = envHost?.trim();
  if (trimmed === undefined || 0 === trimmed.length) {
    return LOOPBACK_HOST;
  }
  if (trimmed === IPV4_WILDCARD) {
    return LOOPBACK_HOST;
  }
  if (trimmed === IPV6_WILDCARD) {
    return IPV6_LOOPBACK;
  }
  return trimmed;
}

/** The probe host as it goes in a URL: an IPv6 address needs brackets there. */
export function probeUrlHost(host: string = resolveProbeHost()): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

/** A URL's hostname as a socket takes it: `hostname` keeps the brackets of an IPv6 address. */
export function socketHost(urlHostname: string): string {
  return urlHostname.replace(/^\[|\]$/g, '');
}

/** Whether `urlHostname`, as the URL parser spells it, is the host dialed for the daemon. */
export function isProbeUrlHostname(urlHostname: string): boolean {
  const daemonUrl = `http://${probeUrlHost()}`;
  return URL.canParse(daemonUrl) && new URL(daemonUrl).hostname === urlHostname;
}

/**
 * Return the other loopback address family when `host` is IPv4 or IPv6 loopback.
 */
export function alternateLoopbackHost(host: string): string | undefined {
  if (host === LOOPBACK_HOST) {
    return IPV6_LOOPBACK;
  }
  if (host === IPV6_LOOPBACK) {
    return LOOPBACK_HOST;
  }
  return undefined;
}
