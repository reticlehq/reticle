import { describe, expect, it } from 'vitest';
import { isDeployedOrigin } from './next-step.js';

// A lease on https://app.reticle.sh was told to run `init` "in the app's folder": a deployed site
// has no folder on this machine, and no init applies to it.
describe('a deployed site', () => {
  it('is an origin with a public name', () => {
    expect(isDeployedOrigin('https://app.reticle.sh')).toBe(true);
    expect(isDeployedOrigin('http://staging.example.com')).toBe(true);
  });

  it('is not a dev server', () => {
    for (const origin of [
      'http://localhost:5173',
      'https://localhost:3000',
      'https://127.0.0.1:8443',
      'https://myapp.test',
      'https://shop.local',
      'https://app.localhost',
      'https://192.168.1.20:3000',
      'http://devbox:3000',
      'not a url',
    ]) {
      expect(isDeployedOrigin(origin)).toBe(false);
    }
  });
});
