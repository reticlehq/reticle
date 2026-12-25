import { describe, expect, it } from 'vitest';
import { readVerifyStorageState, signedInLease } from './verify-storage-state.js';

const URL_ = 'http://localhost:3000/admin';

const PLAYWRIGHT_STATE = {
  cookies: [
    {
      name: 'session',
      value: 'restricted-user',
      domain: 'localhost',
      path: '/',
      expires: -1,
      httpOnly: true,
      secure: false,
      sameSite: 'Lax',
    },
  ],
  origins: [
    { origin: 'http://localhost:3000', localStorage: [{ name: 'role', value: 'viewer' }] },
    { origin: 'http://other.test', localStorage: [{ name: 'role', value: 'admin' }] },
  ],
};

const reading = (text: string) => (): Promise<string> => Promise.resolve(text);

describe('readVerifyStorageState', () => {
  it('turns a Playwright export into a lease seed for the url', async () => {
    const result = await readVerifyStorageState(
      'auth.json',
      URL_,
      reading(JSON.stringify(PLAYWRIGHT_STATE)),
    );
    expect(result).toEqual({
      seedStorage: {
        cookies: PLAYWRIGHT_STATE.cookies,
        local: { role: 'viewer' },
      },
    });
  });

  it('gives an empty seed for a state with nothing in it, so a fresh tab still opens', async () => {
    const result = await readVerifyStorageState(
      'auth.json',
      URL_,
      reading(JSON.stringify({ cookies: [], origins: [] })),
    );
    expect(result).toEqual({});
  });

  it('refuses a file it cannot read, and names the file', async () => {
    const result = await readVerifyStorageState('missing.json', URL_, () =>
      Promise.reject(new Error('ENOENT')),
    );
    expect(result).toHaveProperty('refused');
    expect('refused' in result ? result.refused : '').toContain('missing.json');
  });

  it('refuses a file that is not JSON', async () => {
    const result = await readVerifyStorageState('auth.json', URL_, reading('not json'));
    expect('refused' in result ? result.refused : '').toContain('auth.json');
  });

  it('never prints file content when the JSON is broken', async () => {
    const secret = 's3cr3t-session-token';
    const result = await readVerifyStorageState(
      'auth.json',
      URL_,
      reading(`{"cookies":[{"value":${secret}`),
    );
    const refused = 'refused' in result ? result.refused : '';
    expect(refused).toContain('auth.json');
    // JSON.parse quotes only part of the file, so look for the start of the secret too.
    expect(refused).not.toContain(secret.slice(0, 6));
  });

  it('refuses a state the lease cannot take, before a tab opens', async () => {
    const result = await readVerifyStorageState(
      'auth.json',
      URL_,
      reading(JSON.stringify({ cookies: [{ name: 1 }] })),
    );
    expect(result).toHaveProperty('refused');
  });
});

describe('signedInLease', () => {
  it('changes nothing when no state file was given', async () => {
    expect(await signedInLease(undefined, URL_, reading('{}'))).toEqual({});
  });

  it('asks for a fresh lease with the seed when a file was given', async () => {
    const result = await signedInLease(
      'auth.json',
      URL_,
      reading(JSON.stringify(PLAYWRIGHT_STATE)),
    );
    expect(result).toEqual({
      freshLease: { seedStorage: { cookies: PLAYWRIGHT_STATE.cookies, local: { role: 'viewer' } } },
    });
  });
});
