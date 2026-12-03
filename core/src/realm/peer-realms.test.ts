import { describe, expect, it } from 'vitest';
import { Surface } from 'open-verification';
import {
  COMPUTER_RUNTIME,
  PEER_ADAPTER,
  TERMINAL_RUNTIME,
  isKnownRealm,
  isPeerHello,
  isPeerRealm,
  isRealmName,
  realmOf,
} from './registry.js';
import { AppRuntime } from '@/telemetry-feedback.js';

/**
 * A computer peer is not a runtime of the SDK, and it must still keep its name. A session
 * drops a name that is not a realm, and then every question about that session answers as a web
 * page: desktop advice is not given, and web advice is.
 */
describe('a realm that reaches the bridge as a peer', () => {
  it('is a realm name, and is not an SDK runtime', () => {
    expect(isRealmName(COMPUTER_RUNTIME)).toBe(true);
    expect(isKnownRealm(COMPUTER_RUNTIME)).toBe(false);
    expect(isPeerRealm(COMPUTER_RUNTIME)).toBe(true);
    expect(isPeerRealm(AppRuntime.WEB)).toBe(false);
    expect(isPeerRealm(undefined)).toBe(false);
    expect(Object.values(AppRuntime)).not.toContain(COMPUTER_RUNTIME);
  });

  it('has its own facts: a desktop surface, and not a web view in a shell', () => {
    expect(realmOf(COMPUTER_RUNTIME)).toMatchObject({
      surface: Surface.DESKTOP,
      isDesktopShell: false,
    });
  });

  it('keeps the old answers: an SDK runtime is a realm name, and an unknown name is not', () => {
    expect(isRealmName(AppRuntime.TAURI)).toBe(true);
    expect(isRealmName('x-nobody')).toBe(false);
    expect(isRealmName(undefined)).toBe(false);
  });
});

// Found in review: a terminal said it was the computer, and a page was taken for a peer when it
// loaded from `app://` (an Electron app can). Each is now known by what it says, not by its url.
describe('a terminal, and how a peer is known', () => {
  it('a terminal is a peer realm of its own, kept by its name', () => {
    expect(isRealmName(TERMINAL_RUNTIME)).toBe(true);
    expect(isPeerRealm(TERMINAL_RUNTIME)).toBe(true);
    expect(realmOf(TERMINAL_RUNTIME)).toMatchObject({
      surface: Surface.DESKTOP,
      isDesktopShell: false,
    });
  });

  it('a peer is known by the adapter in its hello; a page from app:// is not a peer', () => {
    expect(isPeerHello([PEER_ADAPTER])).toBe(true);
    expect(isPeerHello(['electron', 'react'])).toBe(false);
    expect(isPeerHello(undefined)).toBe(false);
  });
});
