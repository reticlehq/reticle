import { ReticleEnv } from '@reticlehq/core';
import type { StartOptions } from '@/start-options.js';
import {
  defaultPairingTokenDir,
  nodePairingTokenDeps,
  readOrCreatePairingToken,
  pairingTokenSource,
} from './pairing-token.js';
import { normalizeOrigin } from './origin/origin-follow.js';
import { log } from '@/log.js';

/** Split a comma-separated allowed-origins string into trimmed non-empty entries. */
export function parseAllowedOriginsCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

/**
 * Validate and normalize allowed-origin entries using the same rule `Bridge` applies at startup.
 * Deduplicates valid origins in order and separates entries that fail origin normalization.
 */
export function validateAllowedOrigins(entries: readonly string[]): {
  valid: string[];
  invalid: string[];
} {
  const valid: string[] = [];
  const seen = new Set<string>();
  const invalid: string[] = [];
  for (const entry of entries) {
    const trimmed = entry.trim();
    if (0 === trimmed.length) {
      continue;
    }
    const normalized = normalizeOrigin(trimmed);
    if (null === normalized) {
      invalid.push(trimmed);
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      valid.push(normalized);
    }
  }
  return { valid, invalid };
}

/** The security contract the bridge/daemon enforce: bind host, pairing token, and WS origin allow-list. */
interface BridgeSecurity {
  host?: string;
  token?: string;
  allowedOrigins?: string[];
  /**
   * Which source supplied `token`, decided HERE because this is the only place that knows.
   * By the time the Bridge sees it, an auto-provisioned token and one passed by a caller are the
   * same field — so computing it downstream would report `explicit` for every daemon and describe
   * nothing. See pairingTokenSource for why a refusal needs this at all.
   */
  tokenSource?: ReturnType<typeof pairingTokenSource>;
}

/**
 * Resolve the bridge's security options from explicit options first, then the environment, then the
 * project's `.reticle.json` (`projectAllowedOrigins`). Shared by both `start` and `startDaemon` so
 * the token/host/origin contract is enforced identically on every entrypoint — a past divergence
 * let daemon mode silently run with auth disabled.
 */
export function resolveBridgeSecurity(
  options: StartOptions,
  projectAllowedOrigins?: readonly string[],
): BridgeSecurity {
  const tokenSource = pairingTokenSource({
    explicit: options.token !== undefined && 0 < options.token.length,
    env: process.env,
  });
  const envToken = process.env[ReticleEnv.TOKEN];
  const envOriginsRaw = process.env[ReticleEnv.ALLOWED_ORIGINS];
  const envOrigins =
    envOriginsRaw !== undefined && envOriginsRaw.trim().length > 0
      ? parseAllowedOriginsCsv(envOriginsRaw)
      : undefined;
  const persistedOrigins =
    projectAllowedOrigins !== undefined && projectAllowedOrigins.length > 0
      ? [...projectAllowedOrigins]
      : undefined;
  const host = options.host ?? process.env[ReticleEnv.HOST];
  const token =
    options.token ?? (envToken !== undefined && envToken.length > 0 ? envToken : undefined);
  const allowedOrigins = options.allowedOrigins ?? envOrigins ?? persistedOrigins;
  return {
    ...(host === undefined ? {} : { host }),
    ...(token === undefined ? {} : { token }),
    ...(allowedOrigins === undefined ? {} : { allowedOrigins }),
    tokenSource,
  };
}

/**
 * Same as `resolveBridgeSecurity`, but when no explicit/env token is set it auto-provisions one from
 * ~/.reticle/pairing-token so the bridge always requires a secret by default — this is what closes the
 * "any loopback origin is trusted" gap (a rogue localhost app can't read the file to present it). The
 * build plugins read the same file and inject it, so plugin-served apps stay zero-config. Best-effort:
 * if provisioning fails, the daemon degrades to the prior tokenless behavior rather than failing to start.
 */
export async function resolveBridgeSecurityWithAutoToken(
  options: StartOptions,
  projectAllowedOrigins?: readonly string[],
): Promise<BridgeSecurity> {
  const security = resolveBridgeSecurity(options, projectAllowedOrigins);
  if (security.token !== undefined) {
    return security;
  }
  const dir = options.pairingTokenDir ?? defaultPairingTokenDir();
  const token = await readOrCreatePairingToken(dir, nodePairingTokenDeps());
  if (token === undefined) {
    // Fail-open is deliberate (never block a dev daemon on an unwritable $HOME), but it must be LOUD:
    // the bridge is now trusting every loopback origin. Say so plainly, not just as a silent event.
    log('pairing_token_provision_failed', {
      dir,
      warning:
        'SECURITY: could not provision a pairing token — the bridge is running WITHOUT auth and will trust any localhost origin. Any local process/page can drive your browser sessions. Fix write access to this dir, or set RETICLE_TOKEN.',
    });
    return security;
  }
  return { ...security, token };
}
