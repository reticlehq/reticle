import { LOOPBACK_HOST, ReticleEnv } from '@reticlehq/core';
import { PortPresence } from '@/command/daemon/binding/port-presence.js';

export interface BindTimeoutFacts {
  port: number;
  pid: number;
  probeHost: string;
  configuredHost?: string;
  alternateFamilyHost?: string;
  alternateFamilyAnswered?: boolean;
  pidCommandLine?: string;
  pidIsReticleDaemon?: boolean;
  presence: PortPresence;
  portState?: string;
}

/** Your own daemon is alive and did not answer: the way out is to stop it. */
const STOP_HINT = ' It is still running: run `reticle stop` to stop it.';

/**
 * Explain why the bind probe timed out while the recorded PID is still alive.
 *
 * Returns a specific cause when one is observed (alternate address family, stale PID file
 * naming another process, foreign port holder, or non-default `RETICLE_HOST`), or `undefined`
 * when the daemon appears to still be starting normally.
 */
export function diagnoseBindTimeout(facts: BindTimeoutFacts): string | undefined {
  const stopHint = true === facts.pidIsReticleDaemon ? STOP_HINT : '';
  if (true === facts.alternateFamilyAnswered && facts.alternateFamilyHost !== undefined) {
    return (
      `the daemon answered on ${facts.alternateFamilyHost}:${String(facts.port)}, ` +
      `not ${facts.probeHost}:${String(facts.port)} (different address family).${stopHint}`
    );
  }
  if (false === facts.pidIsReticleDaemon) {
    const command = facts.pidCommandLine?.trim();
    const label = command !== undefined && 0 < command.length ? ` ("${command}")` : '';
    return (
      `the pid file for :${String(facts.port)} names pid ${String(facts.pid)}${label}, ` +
      'which is not a Reticle daemon.'
    );
  }
  if (facts.presence === PortPresence.FOREIGN && facts.portState !== undefined) {
    // `describePortState` already names `reticle stop` when the holder is your own daemon.
    return facts.portState;
  }
  if (
    facts.configuredHost !== undefined &&
    0 < facts.configuredHost.length &&
    facts.configuredHost !== LOOPBACK_HOST
  ) {
    return (
      `${ReticleEnv.HOST} is set to ${facts.configuredHost}, and no daemon answered on ` +
      `${facts.probeHost}:${String(facts.port)}.${stopHint}`
    );
  }
  return undefined;
}
