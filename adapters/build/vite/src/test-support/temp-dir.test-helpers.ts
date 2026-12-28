import { existsSync, readdirSync, rmSync } from 'node:fs';

/**
 * Remove a temp folder that a test made.
 *
 * On Windows, a folder can stay locked for a short time after a test closes its last handle in it.
 * An antivirus scan, the indexer or a child process that is still exiting can hold it. `rmSync` then
 * throws `EBUSY`, `ENOTEMPTY` or `EPERM`, and the cleanup fails a test that passed (#2158). Node
 * retries exactly these errors when the call passes `maxRetries`.
 */
export function removeTempDirSync(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (error) {
    // Name what is still there: a bare ENOTEMPTY does not say which writer outlived the test.
    const left = existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String) : [];
    throw new Error(`could not remove ${dir}; still in it: ${left.join(', ') || '(nothing)'}`, {
      cause: error,
    });
  }
}
