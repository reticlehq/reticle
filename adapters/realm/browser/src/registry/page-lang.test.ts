import { afterEach, describe, expect, it } from 'vitest';
import { pageLang } from './declared-platform.js';
import { buildSnapshot } from '@/dom/snapshot.js';

/** The page language that the recorder and the status snapshot read (#2278). */
describe('pageLang', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('lang');
  });

  it('reads the lang attribute of <html>', () => {
    document.documentElement.lang = 'ar';
    expect(pageLang()).toBe('ar');
  });

  it('is undefined when the page sets no language', () => {
    expect(pageLang()).toBeUndefined();
  });

  it('is undefined for a blank lang attribute', () => {
    document.documentElement.lang = '   ';
    expect(pageLang()).toBeUndefined();
  });

  it('reads the language the app set after load, not the one it started with', () => {
    document.documentElement.lang = 'en';
    document.documentElement.lang = 'ar';
    expect(pageLang()).toBe('ar');
  });

  // Replay reads the language from the status snapshot when a step misses (#2278).
  it('is in the status snapshot, and absent there when the page sets none', () => {
    expect(buildSnapshot({ mode: 'status' }).status).not.toHaveProperty('lang');
    document.documentElement.lang = 'ar';
    expect(buildSnapshot({ mode: 'status' }).status.lang).toBe('ar');
  });
});
