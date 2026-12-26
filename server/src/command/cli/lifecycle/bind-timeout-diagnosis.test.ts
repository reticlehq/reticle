import { describe, expect, it } from 'vitest';
import { LOOPBACK_HOST, ReticleEnv } from '@reticlehq/core';
import { IPV6_LOOPBACK } from '@/command/daemon/binding/loopback-alias.js';
import { PortPresence } from '@/command/daemon/binding/port-presence.js';
import { alternateLoopbackHost, resolveProbeHost } from '@/command/daemon/binding/probe-host.js';
import { diagnoseBindTimeout } from './bind-timeout-diagnosis.js';

const TEST_PORT = 4477;
const TEST_PID = 12345;
const CUSTOM_HOST = '192.0.2.10';
const IPV4_WILDCARD = '0.0.0.0';
const IPV6_WILDCARD = '::';

describe('resolveProbeHost and alternateLoopbackHost', () => {
  it('defaults to IPv4 loopback when unset or blank', () => {
    expect(resolveProbeHost(undefined)).toBe(LOOPBACK_HOST);
    expect(resolveProbeHost('   ')).toBe(LOOPBACK_HOST);
  });

  it('maps wildcard bind hosts to their loopback equivalents', () => {
    expect(resolveProbeHost(IPV4_WILDCARD)).toBe(LOOPBACK_HOST);
    expect(resolveProbeHost(IPV6_WILDCARD)).toBe(IPV6_LOOPBACK);
  });

  it('preserves explicit IPv6 loopback and custom hosts', () => {
    expect(resolveProbeHost(IPV6_LOOPBACK)).toBe(IPV6_LOOPBACK);
    expect(resolveProbeHost(` ${CUSTOM_HOST} `)).toBe(CUSTOM_HOST);
  });

  it('returns the alternate loopback family for IPv4 and IPv6 loopback', () => {
    expect(alternateLoopbackHost(LOOPBACK_HOST)).toBe(IPV6_LOOPBACK);
    expect(alternateLoopbackHost(IPV6_LOOPBACK)).toBe(LOOPBACK_HOST);
    expect(alternateLoopbackHost(CUSTOM_HOST)).toBeUndefined();
  });
});

describe('diagnoseBindTimeout', () => {
  it('reports when the daemon answered on the alternate address family', () => {
    const reason = diagnoseBindTimeout({
      port: TEST_PORT,
      pid: TEST_PID,
      probeHost: LOOPBACK_HOST,
      alternateFamilyHost: IPV6_LOOPBACK,
      alternateFamilyAnswered: true,
      presence: PortPresence.FREE,
    });
    expect(reason).toContain(IPV6_LOOPBACK);
    expect(reason).toContain(LOOPBACK_HOST);
    expect(reason).toContain('address family');
  });

  it('reports when the pid file names a process that is not a Reticle daemon', () => {
    const reason = diagnoseBindTimeout({
      port: TEST_PORT,
      pid: TEST_PID,
      probeHost: LOOPBACK_HOST,
      pidCommandLine: '/usr/bin/python3 -m http.server',
      pidIsReticleDaemon: false,
      presence: PortPresence.FREE,
    });
    expect(reason).toContain(String(TEST_PID));
    expect(reason).toContain('not a Reticle daemon');
  });

  it('reports when a different host is configured via RETICLE_HOST', () => {
    const reason = diagnoseBindTimeout({
      port: TEST_PORT,
      pid: TEST_PID,
      probeHost: CUSTOM_HOST,
      configuredHost: CUSTOM_HOST,
      presence: PortPresence.FREE,
    });
    expect(reason).toContain(CUSTOM_HOST);
    expect(reason).toContain(ReticleEnv.HOST);
  });

  it('reports the port holder when the port is foreign', () => {
    const portState =
      'port 4477 is held by YOUR Reticle daemon (pid 12345), and it is not responding';
    const reason = diagnoseBindTimeout({
      port: TEST_PORT,
      pid: TEST_PID,
      probeHost: LOOPBACK_HOST,
      presence: PortPresence.FOREIGN,
      portState,
    });
    expect(reason).toBe(portState);
  });

  it('returns undefined when no specific cause is observed', () => {
    const reason = diagnoseBindTimeout({
      port: TEST_PORT,
      pid: TEST_PID,
      probeHost: LOOPBACK_HOST,
      presence: PortPresence.FREE,
    });
    expect(reason).toBeUndefined();
  });
});
