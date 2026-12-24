import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { dotEnvPair } from '@/machine/dotenv-line.js';

/**
 * Two guards that keep Reticle's own development off its telemetry.
 *
 * `.env` is the convenient one and is useful to every user: put `RETICLE_TELEMETRY=0` in a project's
 * `.env` and the daemon honours it. But `.env` is gitignored, so it exists only on the machine that
 * created it — a fresh clone of this repo would phone home on the first `reticle serve` a
 * contributor runs. `isReticleSourceCheckout` closes that: the marker is the committed root
 * package.json, so the guarantee travels with the repository instead of with one developer's
 * untracked file.
 */

/** The monorepo's root package name — the one committed marker that says "this IS Reticle". */
const MONOREPO_NAME = 'reticle-monorepo';

/** Walk up from `cwd` to the filesystem root, looking for a package.json that names this monorepo. */
export function isReticleSourceCheckout(cwd: string): boolean {
  let dir = cwd;
  const { root } = parse(cwd);
  for (;;) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(pkg, 'utf8'));
        const name =
          'object' === typeof parsed && parsed !== null
            ? (parsed as { name?: unknown }).name
            : undefined;
        if (name === MONOREPO_NAME) {
          return true;
        }
      } catch {
        /* an unreadable/!JSON package.json simply is not the marker */
      }
    }
    if (dir === root) {
      return false;
    }
    const next = dirname(dir);
    if (next === dir) {
      return false;
    }
    dir = next;
  }
}

/**
 * Load `<dir>/.env` into `env`. Best-effort and deliberately minimal — no expansion, no multiline.
 *
 * A variable already present in the environment ALWAYS wins. A .env that overrode an explicit
 * `RETICLE_PORT` from the caller's shell would bind the daemon somewhere the caller never asked for,
 * which is a worse surprise than the convenience is worth.
 */
export function loadDotEnv(dir: string, env: NodeJS.ProcessEnv = process.env): void {
  const file = join(dir, '.env');
  let text: string;
  try {
    if (!existsSync(file)) {
      return;
    }
    text = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const raw of text.split('\n')) {
    const pair = dotEnvPair(raw); // undefined for a malformed line: skip it, do not fail the whole file
    if (pair !== undefined && env[pair.key] === undefined) {
      env[pair.key] = pair.value;
    }
  }
}
