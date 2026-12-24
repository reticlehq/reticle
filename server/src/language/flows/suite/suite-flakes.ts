/**
 * Accrue a suite run's outcomes into the flake ledger, and report what the ledger knows.
 *
 * This existed twice — once in `flow_verify`'s sequential branch and once, after #240, in its
 * parallel branch. That duplication is not incidental: the parallel branch shipped WITHOUT it, so an
 * agent verifying in parallel built no flake evidence at all and never saw the quarantine set, and
 * nothing went red because the other copy was still correct. One function both branches call is what
 * makes that miss impossible on one side only.
 *
 * It is also what makes the behaviour testable. The handler itself needs a live browser session, so
 * both branches were only ever pinned by tests that RE-IMPLEMENTED this loop — which passed with the
 * shipped code reverted (measured on #240: 4/4 green with the fix absent). Extracted, the real thing
 * runs in a unit test.
 *
 * Best-effort on both halves, deliberately: a flake ledger is memory, not a gate. A full disk must
 * never turn a working verification into an error.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ReplayStatus, ReticleDir } from '@reticlehq/core';
import { FlakeStore } from '@/language/flows/stores/flake-store.js';
import type { FileSystemPort } from '@/memory/project/fs/fs-port.js';

/** Just the shape this needs from a replay — so a test does not have to build a whole result. */
interface FlakeOutcome {
  readonly name: string;
  readonly status: ReplayStatus;
}

const run = promisify(execFile);
const APP_CODE = ['--', ':/', `:(top,exclude,glob)**/${ReticleDir.ROOT}/**`];
const GIT_OUTPUT_LIMIT_BYTES = 64 * 1024 * 1024;

/**
 * True when `cwd` is in a git checkout, also one that git cannot read. With no git program, a
 * "dubious ownership" refusal or a broken `.git`, git itself cannot answer, but the entry is there.
 */
function inCheckout(cwd: string): boolean {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) {
      return true;
    }
    if (dirname(dir) === dir) {
      return false;
    }
  }
}

/**
 * A hash of the commit and the uncommitted changes, `null` when git cannot name the code of a
 * checkout, or `undefined` outside git.
 */
async function codeState(cwd: string): Promise<string | null | undefined> {
  const git = async (args: string[]): Promise<string> =>
    (await run('git', args, { cwd, maxBuffer: GIT_OUTPUT_LIMIT_BYTES })).stdout;
  try {
    const untracked = (
      await git(['ls-files', '--others', '--exclude-standard', '-z', '--full-name', ...APP_CODE])
    )
      .split('\0')
      .filter((file) => file.length > 0);
    const top = (await git(['rev-parse', '--show-toplevel'])).trim();
    const added =
      0 === untracked.length ? '' : await git(['-C', top, 'hash-object', '--', ...untracked]);
    return createHash('sha256')
      .update(await git(['rev-parse', 'HEAD']))
      .update(await git(['diff', '--no-ext-diff', '--no-color', 'HEAD', ...APP_CODE]))
      .update(untracked.join('\n'))
      .update(added)
      .digest('hex');
  } catch {
    return inCheckout(cwd) ? null : undefined;
  }
}

/**
 * Record every outcome, then ask which flows are intermittent.
 *
 * Anything that is not `OK` — `ERROR` or `DRIFT` — counts as a failure for the ledger. That is the
 * rule both call sites already used, preserved rather than chosen here.
 */
export async function recordSuiteFlakes(
  fs: FileSystemPort,
  reticleRoot: string,
  runs: readonly { readonly replay: FlakeOutcome }[],
): Promise<readonly string[]> {
  const flakes = new FlakeStore(fs, reticleRoot);
  const code = await codeState(dirname(reticleRoot));
  for (const { replay } of runs) {
    if (replay.status === ReplayStatus.UNVERIFIABLE) {
      continue;
    }
    await flakes
      .record(replay.name, ReplayStatus.OK === replay.status, code)
      .catch(() => undefined);
  }
  return flakes.flakyFlows().catch(() => []);
}
