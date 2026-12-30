// Releasing and renewing a lease: the release and renew tools, and the release path `reticle_session { action: "end" }` shares.

import { z } from 'zod';
import { NARRATION_HERE, ReticleTool, SessionState, asString } from '@reticlehq/core';
import { emitTurnHook } from '@/hooks/hook-emit.js';
import { AGENT_DRIVING_HERE_AGAIN } from '@/portal/session/lease-visibility.js';
import { dropArtifactRootClaim } from '@/memory/project/root-claims.js';
import {
  RECORDING_SUMMARY_OUTPUT,
  type RecordingSummary,
  stopLeaseRecording,
} from '@/features/visual/lease-recording.js';
import { MAX_LEASE_TTL_MS, type BrowserPool } from '@/portal/pool/browser-pool.js';
import type { ToolDef, ToolDeps } from './tool-kit.js';
import { tellWatchers } from './lease-watchers.js';

/**
 * Per-lease lifetime in ms (#2316). Positive integer capped at MAX_LEASE_TTL_MS so a long journey
 * (such as a sign-in with a one-time code) can ask for more time without holding a slot forever.
 */
export const leaseTtlMsSchema = z.number().finite().int().positive().max(MAX_LEASE_TTL_MS);

export const LEASE_ACQUIRE_CALL = 'reticle_lease{action:"acquire"}';

const LEASE_RELEASE_CALL = 'reticle_lease{action:"release"}';

export const POOL_UNAVAILABLE =
  'browser pool unavailable — the lease tools need the daemon-managed pool (start Reticle via `reticle mcp`).';

export const LEASE_RELEASE_TOOL: ToolDef = {
  name: ReticleTool.LEASE_RELEASE,
  description:
    'Release a leased browser context by sessionId, closing it and freeing the pool slot for a queued acquire. Call this when a flow finishes so the pool stays within its concurrency cap. With no sessionId, it releases the one lease this agent holds.',
  inputSchema: {
    sessionId: z
      .string()
      .optional()
      .describe(
        'The leased sessionId returned by reticle_lease{action:"acquire"}. Omit it when this agent holds one lease.',
      ),
  },
  outputSchema: {
    released: z.boolean(),
    leased: z.number(),
    note: z.string().optional(),
    recording: RECORDING_SUMMARY_OUTPUT,
  },
  handler: async (deps: ToolDeps, args) => {
    const pool = deps.pool;
    if (pool === undefined) {
      throw new Error(POOL_UNAVAILABLE);
    }
    const sessionId = asString(args['sessionId']) ?? ownOnlyLease(deps, pool);
    // No id and no lease of this agent: `session end` released it already, so nothing is left to do.
    if (sessionId === undefined) {
      return { released: false, leased: pool.leasedSessionIds().length, note: NO_OWN_LEASE };
    }
    // An id that holds no lease (a typo, or one that expired) answered `released: true`.
    if (pool.leaseUrl(sessionId) === undefined) {
      // Aged out: the right call, made after the pool closed it. Not a wrong id.
      if (true === pool.wasReapedLease?.(sessionId)) {
        return { released: false, leased: pool.leasedSessionIds().length, note: LEASE_EXPIRED };
      }
      const held = pool.leasedSessionIds();
      throw new Error(
        `${LEASE_RELEASE_CALL}: no lease '${sessionId}' is held, so nothing was released. ` +
          (0 === held.length ? 'No lease is held now.' : `Leases held now: ${held.join(', ')}.`),
      );
    }
    return { released: true, ...(await releaseLease(deps, pool, sessionId)) };
  },
};

const LEASE_EXPIRED =
  'This lease expired and the pool closed it already, so there is nothing to release. Acquire a new lease to drive the page again.';

const NO_OWN_LEASE =
  'This agent holds no lease, so nothing was released. reticle_session { action: "end" } releases the lease of the session it ends.';

/**
 * The one lease this caller holds, for a release or renew with no sessionId, or undefined when it
 * holds none. Another agent's lease is never this caller's to act on (#1226), so several is a
 * refusal that names what is held.
 */
export function ownOnlyLease(
  deps: ToolDeps,
  pool: BrowserPool,
  caller = LEASE_RELEASE_CALL,
): string | undefined {
  const own = pool.leasedSessionIds().filter((id) => pool.heldBy(id, deps.attachId));
  const [only] = own;
  if (1 < own.length) {
    throw new Error(
      `${caller} needs a sessionId: this agent holds ${String(own.length)} leases: ${own.join(', ')}.`,
    );
  }
  return only;
}

/**
 * Release one lease and everything that hangs off it. Returns how many leases are still held.
 *
 * Shared with `reticle_session { action: "end" }`: an ended session that kept its lease stayed
 * connected until the reaper took it, and every id-less call from the next agent was refused as
 * ambiguous in the meantime.
 */
export async function releaseLease(
  deps: ToolDeps,
  pool: BrowserPool,
  sessionId: string,
): Promise<{ leased: number; recording?: RecordingSummary }> {
  // Read the project BEFORE releasing: afterwards the session is gone and there is nothing to
  // ask which project it belonged to.
  const projectId = deps.sessions.get(sessionId)?.projectId;
  // Before the page closes, so the last frames are written; returned, so each caller can say where.
  const recording = await stopLeaseRecording(sessionId, deps.sessions.get(sessionId), deps.now);
  await pool.release(sessionId);
  dropArtifactRootClaim(sessionId);
  // The lease's session is gone, so its run ended: the control panel stops showing it as running.
  emitTurnHook(SessionState.ENDED, undefined, sessionId);
  // Only once the LAST lease is gone. Announcing "live again" while another lease still drives
  // would be a lie, and a HUD that says the wrong thing is worse than one that says nothing.
  if (0 === pool.activeCount()) {
    tellWatchers(deps, projectId, AGENT_DRIVING_HERE_AGAIN, NARRATION_HERE);
  }
  return { leased: pool.activeCount(), ...(recording === undefined ? {} : { recording }) };
}

const LEASE_RENEW_CALL = 'reticle_lease{action:"renew"}';

const LEASE_EXPIRED_RENEW =
  'This lease expired and the pool closed it already, so it cannot be renewed. Acquire a new lease to drive the page again.';

const NO_OWN_LEASE_RENEW = `This agent holds no lease to renew. Acquire a lease with ${LEASE_ACQUIRE_CALL} first.`;

export const LEASE_RENEW_TOOL: ToolDef = {
  name: ReticleTool.LEASE_RENEW,
  description:
    'Renew a held browser lease by sessionId, resetting its expiry clock and optionally setting a new lifetime within the cap. Omit sessionId when this agent holds one lease.',
  inputSchema: {
    sessionId: z
      .string()
      .optional()
      .describe(
        'The leased sessionId returned by reticle_lease{action:"acquire"}. Omit it when this agent holds one lease.',
      ),
    ttl_ms: leaseTtlMsSchema
      .optional()
      .describe(
        `Optional new lifetime in ms for this lease (capped at ${String(MAX_LEASE_TTL_MS)} ms). Omit to keep its current lifetime and reset the expiry clock.`,
      ),
  },
  outputSchema: {
    renewed: z.boolean(),
    sessionId: z.string(),
    expiresInMs: z.number(),
    leased: z.number(),
  },
  handler: (deps: ToolDeps, args) =>
    Promise.resolve().then(() => {
      const pool = deps.pool;
      if (pool === undefined) {
        throw new Error(POOL_UNAVAILABLE);
      }
      const sessionId = asString(args['sessionId']) ?? ownOnlyLease(deps, pool, LEASE_RENEW_CALL);
      if (sessionId === undefined) {
        throw new Error(`${LEASE_RENEW_CALL}: ${NO_OWN_LEASE_RENEW}`);
      }
      if (pool.leaseUrl(sessionId) === undefined) {
        if (true === pool.wasReapedLease?.(sessionId)) {
          throw new Error(`${LEASE_RENEW_CALL}: ${LEASE_EXPIRED_RENEW}`);
        }
        const held = pool.leasedSessionIds();
        throw new Error(
          `${LEASE_RENEW_CALL}: no lease '${sessionId}' is held, so nothing was renewed. ` +
            (0 === held.length ? 'No lease is held now.' : `Leases held now: ${held.join(', ')}.`),
        );
      }
      if (!pool.heldBy(sessionId, deps.attachId)) {
        throw new Error(
          `${LEASE_RENEW_CALL}: lease '${sessionId}' belongs to another caller and cannot be renewed here.`,
        );
      }
      let ttlMs: number | undefined;
      if (args['ttl_ms'] !== undefined) {
        const parsed = leaseTtlMsSchema.safeParse(args['ttl_ms']);
        if (!parsed.success) {
          throw new Error(
            `${LEASE_RENEW_CALL}: ttl_ms must be a positive integer up to ${String(MAX_LEASE_TTL_MS)}.`,
          );
        }
        ttlMs = parsed.data;
      }
      const renewed = pool.renew(sessionId, ttlMs);
      if (renewed === undefined) {
        throw new Error(`${LEASE_RENEW_CALL}: no lease '${sessionId}' is held.`);
      }
      return {
        renewed: true,
        sessionId,
        expiresInMs: renewed.expiresInMs,
        leased: pool.activeCount(),
      };
    }),
};
