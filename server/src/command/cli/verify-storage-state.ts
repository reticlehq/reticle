// Reads the Playwright storage state for `verify --expect --storage-state` (#1714) and turns it
// into a lease seed. Bad files are refused before any tab opens.
import { readFile } from 'node:fs/promises';
import { SeedStorageSchema, type SeedStorage } from '@reticlehq/core';
import { seedFromStorageState } from '@/portal/input/storage-fixture.js';

const CANNOT_READ = 'cannot read the storage state';
const NOT_JSON = 'the storage state is not JSON';
const CANNOT_SEED = 'the storage state cannot seed a tab';

export type VerifyStorageState = { seedStorage?: SeedStorage } | { refused: string };

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function readVerifyStorageState(
  file: string,
  url: string,
  read: (file: string) => Promise<string>,
): Promise<VerifyStorageState> {
  let text: string;
  try {
    text = await read(file);
  } catch (error) {
    return { refused: `${CANNOT_READ}: ${file} (${reasonOf(error)})` };
  }
  let state: unknown;
  try {
    state = JSON.parse(text);
  } catch {
    // Not the parser's message: it quotes part of the file, which can be a session cookie.
    return { refused: `${NOT_JSON}: ${file}` };
  }
  const seed = seedFromStorageState(state, url);
  if (seed === undefined) {
    return {};
  }
  const parsed = SeedStorageSchema.safeParse(seed);
  if (!parsed.success) {
    // Paths only, never values: the file holds session cookies.
    const where = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    return { refused: `${CANNOT_SEED}: ${file} (check: ${where})` };
  }
  return { seedStorage: parsed.data };
}

export async function signedInLease(
  file: string | undefined,
  url: string,
  read: (file: string) => Promise<string> = (f) => readFile(f, 'utf8'),
): Promise<{ freshLease?: { seedStorage?: SeedStorage } } | { refused: string }> {
  if (file === undefined) {
    return {};
  }
  const state = await readVerifyStorageState(file, url, read);
  return 'refused' in state ? state : { freshLease: state };
}
