// #2148: every zero-install lease waited 10 s for an app SDK before the reader went in. On a public
// site the daemon refuses the app's own SDK, so nothing could ever dial: the wait was pure delay on
// each Harness task. A local page, or an origin the daemon allows, keeps the full wait (#1530, #1555).
import { describe, expect, it } from 'vitest';
import { appOriginMayDial } from '@/portal/bridge/origin/app-origin.js';
import { appSdkCannotDial, connectOrInject } from './lease-readiness.js';

describe('appSdkCannotDial', () => {
  const mayDial = (origin: string): boolean => 'http://localhost:3000' === origin;

  it('is true for a public site that the daemon would refuse', () => {
    expect(appSdkCannotDial('https://books.toscrape.com/', mayDial, false)).toBe(true);
  });

  it('is false for an origin the daemon admits', () => {
    expect(appSdkCannotDial('http://localhost:3000/app', mayDial, false)).toBe(false);
  });

  it('is false for a production-mode lease: that site carries its own SDK', () => {
    expect(appSdkCannotDial('https://books.toscrape.com/', mayDial, true)).toBe(false);
  });

  it('is false for a URL it cannot read', () => {
    expect(appSdkCannotDial('not a url', mayDial, false)).toBe(false);
  });
});

describe('connectOrInject on a page whose SDK cannot dial', () => {
  it('injects the reader before any connect wait', async () => {
    const order: string[] = [];
    let connected = false;
    const lease = {
      injectReader: () => {
        order.push('inject');
        connected = true;
        return Promise.resolve(true);
      },
    };
    const wait = (isConnected: () => boolean): Promise<boolean> => {
      order.push('wait');
      return Promise.resolve(isConnected());
    };
    const out = await connectOrInject(lease, () => connected, wait, 0, true);
    expect(out).toEqual({ ready: true, zeroInstall: true });
    expect(order[0]).toBe('inject');
  });
});

describe('appOriginMayDial', () => {
  it('admits a local page and an allowed origin, and refuses a public one', () => {
    const allowed = ['http://myapp.test'];
    expect(appOriginMayDial('http://localhost:5173', allowed)).toBe(true);
    expect(appOriginMayDial('http://myapp.test', allowed)).toBe(true);
    expect(appOriginMayDial('https://books.toscrape.com', allowed)).toBe(false);
    expect(appOriginMayDial('https://books.toscrape.com', undefined)).toBe(false);
  });
});
