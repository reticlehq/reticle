/**
 * Which `.reticle` a connected session's artifacts belong in — the IO half.
 *
 * `resolveArtifactRoot` and `unmatchedRoot` next door are pure on purpose; this is the file that
 * goes to disk for them: the user-level project registry, config discovery, and the one question
 * that decides whether the daemon may write into its own working directory at all.
 *
 * It lives here rather than in the daemon bootstrap because it is a subject, not wiring — and
 * because the bootstrap is at its line cap, which is the cohesion signal that rule doing its job.
 *
 * ## Why `artifactRootResolver` takes a `deps`
 *
 * Both of its IO answers come from the REAL disk and the REAL `process.cwd()`: which projects this
 * machine knows, and whether the daemon's own directory declares one. That left the file untestable
 * at the level where its defect actually lives — the `unmatchedRoot` specs next door hand a
 * `daemonProjectId` straight in, so a mistake in READING it would leave every one of them green
 * while the worktree bug reproduced unchanged. The defaults are the production answers; the seam is
 * what lets a test say "these are the projects on this machine" without one.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import {
  PROJECT_REGISTRY_FILE,
  emptyProjectRegistry,
  parseProjectRegistry,
  type ProjectCandidate,
} from '@reticlehq/core/artifacts';
import {
  DevServerEntrySchema,
  samePath,
  type Checkout,
  type ProjectId,
  ReticleDir,
  ReticleEnv,
  devServerRegistryPort,
} from '@reticlehq/core';
import {
  discoverProjectConfigs,
  hasProjectConfig,
  type ConfigDiscovery,
} from '@/command/cli/config/config-discovery.js';
import { log } from '@/log.js';
import { isUnmatchedRoot } from '@/memory/project/dir/reticle-dir.js';
import { checkoutAt, hasLinkedWorktrees } from '@/command/cli/config/checkout.js';
import {
  ArtifactRootReason,
  projectCandidatesFrom,
  rebaseIntoCheckout,
  resolveArtifactRoot,
  unmatchedRoot,
  type ArtifactRoot,
} from './artifact-root.js';

/**
 * May the daemon write into this `.reticle` root? This is the one answer for every writer.
 *
 * The resolver asks it ONCE for the daemon's own root: a directory does not become a project
 * between two tabs connecting, and this is the IO half `unmatchedRoot` deliberately does not do.
 * A writer that holds a root for the daemon's life (the impact ledger) asks it on each write, so
 * that it starts to write into the project when `init` wires it.
 */
export function mayWriteIntoRoot(reticleRoot: string): boolean {
  try {
    // Either mark counts. `.reticle.json` means somebody ran `init` here; an existing `.reticle/`
    // means Reticle has been invited into this tree before, including by a version that predates
    // the config file. A directory with neither has never agreed to hold anybody's session data.
    // An unmatched bucket is in the user's own `~/.reticle`, which is Reticle's to write.
    return (
      existsSync(reticleRoot) ||
      hasProjectConfig(dirname(reticleRoot)) ||
      isUnmatchedRoot(reticleRoot)
    );
  } catch {
    // Unreadable is not a licence to write. Treat it as somebody else's directory.
    return false;
  }
}

/**
 * The project a candidate list says lives at the daemon's own directory.
 *
 * Not the same question as `mayWriteIntoRoot`: that one asks whether the tree invited Reticle in
 * at all (either mark counts, including a bare `.reticle/` from a version that predates the config
 * file), and this one asks WHICH project it is. The difference is the whole of #1244 — a daemon in
 * repo A serving an app from a git worktree B belongs to A and is being asked about B.
 *
 * Takes the candidates rather than gathering them, so the answer is a function of one list and a test
 * can supply it. Read from that same list the resolver already builds, so there is one answer to
 * "where does this project live" rather than a second `.reticle.json` parser here. A daemon whose
 * root was passed explicitly (`--root`, or an embedder's own `reticleRoot`) is not in that list and
 * answers undefined, which is the safe direction: it cannot prove the named project is its own, so it
 * declines the daemon root and the session goes to the unmatched bucket instead.
 */
function daemonOwnProjectId(
  daemonRoot: string,
  candidates: readonly ProjectCandidate[],
): string | undefined {
  const directory = dirname(daemonRoot);
  const own = candidates.find((candidate) => candidate.directory === directory)?.projectId;
  // A monorepo root carries the id of the app `init --app` wired, as a pointer for an agent started
  // there. When an app inside the root declares the same id, the root is pointing at it, not being
  // it: answering with the id handed a second checkout's flows to this root with no warning.
  const pointer = candidates.some(
    (candidate) =>
      candidate.projectId === own &&
      candidate.directory !== directory &&
      isInside(directory, candidate.directory),
  );
  return pointer ? undefined : own;
}

/** Is `dir` strictly inside `root`? */
function isInside(root: string, dir: string): boolean {
  const rel = relative(root, dir);
  return 0 < rel.length && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Every project this machine knows the directory of: discovered `.reticle.json` files first, then
 * the user-level registry, then the dev servers the build plugin announced. Read on each call, since
 * `init` can run in another terminal while the daemon is up.
 *
 * Exported because sync must cover exactly the projects runs are written into. It kept its own list
 * without the announced dev servers, so a project known only through its running dev server had its
 * runs written to its `.reticle/runs/` and never sent, with nothing reporting a problem.
 */
export function knownProjectCandidates(): ProjectCandidate[] {
  let registry = emptyProjectRegistry();
  try {
    const path = join(homedir(), ReticleDir.ROOT, PROJECT_REGISTRY_FILE);
    registry = existsSync(path)
      ? parseProjectRegistry(JSON.parse(readFileSync(path, 'utf8')))
      : registry;
  } catch {
    // A cache that cannot be read is an empty cache, never an error: the daemon still resolves
    // through discovery, and falls back to its own root exactly as it did before this existed.
  }
  let discovery: ConfigDiscovery = { found: [], searched: [] };
  try {
    discovery = discoverProjectConfigs(process.cwd());
  } catch {
    // Same reasoning: a diagnostic search that throws must not take a tool call with it.
  }
  return projectCandidatesFrom(discovery, registry, announcedDevServers());
}

/**
 * The dev servers the build plugin announced, with the project id and root each serves. Read from
 * the same state directory the plugin writes to. Unreadable or malformed entries are skipped: a stale
 * announcement only ever names a directory that really was that project.
 */
function announcedDevServers(): { projectId?: string | undefined; root: string }[] {
  const override = process.env[ReticleEnv.STATE_DIR];
  const dir =
    override !== undefined && 0 < override.length ? override : join(homedir(), ReticleDir.ROOT);
  const servers: { projectId?: string | undefined; root: string }[] = [];
  try {
    for (const name of readdirSync(dir)) {
      if (null === devServerRegistryPort(name)) {
        continue;
      }
      try {
        const parsed = DevServerEntrySchema.safeParse(
          JSON.parse(readFileSync(join(dir, name), 'utf8')),
        );
        if (parsed.success) {
          servers.push({ projectId: parsed.data.projectId, root: parsed.data.root });
        }
      } catch {
        /* one bad announcement does not hide the others */
      }
    }
  } catch {
    /* no state directory yet: nothing has been announced */
  }
  return servers;
}

/**
 * The directory of the project a page announced, or undefined when this machine does not know it.
 *
 * A daemon is shared: started from `$HOME`, a monorepo root, or another project's MCP client, its
 * cwd is often not the app that sent the HELLO. The version-skew remedy read `package.json` from
 * cwd anyway, so it fell back to the generic sensor package and told a Next.js project to install
 * `@reticlehq/browser` (#1135). This is the same lookup the artifact root uses, keyed by the page's
 * own project id.
 */
export function projectDirectoryFor(projectId: string | undefined): string | undefined {
  if (projectId === undefined) {
    return undefined;
  }
  const directories = new Set(
    knownProjectCandidates()
      .filter((candidate) => candidate.projectId === projectId)
      .map((candidate) => candidate.directory),
  );
  // Two checkouts declaring one id are refused, as the artifact root refuses them: naming one of
  // them would read the wrong app's package.json and prescribe its packages to the other.
  return 1 === directories.size ? [...directories][0] : undefined;
}

/** Where this resolver gets its IO answers. The defaults are the production ones. */
export interface ArtifactRootResolverDeps {
  /** Every project this machine knows about. Defaults to discovery + the user registry. */
  candidates?: () => ProjectCandidate[];
  /** Whether the daemon's own directory is a Reticle project. Defaults to looking at disk. */
  daemonIsProject?: (daemonRoot: string) => boolean;
  /**
   * The directory of the dev server that served a page origin, or undefined when unobservable.
   * Required, not defaulted: the production answer reads daemon state and shells out, which is the
   * wiring layer's business (`portal/session/serving-directory.ts`), and a resolver built without it
   * would silently keep sending every worktree's artifacts to the primary checkout.
   */
  servingDirectory: (origin: string) => string | undefined;
  /** The live dev server that supplied the page's assets, if the page came from a backend. */
  assetDirectory?: (origin: string, projectId: string, projectRoot: string) => string | undefined;
  /** The git checkout a directory is in. Defaults to reading `.git` on disk. */
  checkout?: (dir: string) => Checkout | undefined;
  /** Whether a repository has linked worktrees. Defaults to one directory read. */
  hasWorktrees?: (commonDir: string) => boolean;
}

export function artifactRootResolver(
  daemonRoot: string,
  deps: ArtifactRootResolverDeps,
): (projectId: ProjectId | undefined, origin?: string, projectRoot?: string) => ArtifactRoot {
  const candidates = deps.candidates ?? knownProjectCandidates;
  const sitsInAProject = deps.daemonIsProject ?? mayWriteIntoRoot;
  const { servingDirectory } = deps;
  const daemonIsProject = sitsInAProject(daemonRoot);
  // Resolved beside it and ONCE, for the same reason: a directory's `.reticle.json` does not change
  // between two tabs connecting. Only read when the daemon really is in a project, since it is the
  // sole thing that can license a write into the daemon's own tree.
  const daemonProjectId = daemonIsProject
    ? daemonOwnProjectId(daemonRoot, candidates())
    : undefined;
  /** Said once per project, reason and folder: one session's calls repeated it 16 times in 3s. */
  const told = new Set<string>();
  const checkout = deps.checkout ?? checkoutAt;
  const hasWorktrees = deps.hasWorktrees ?? hasLinkedWorktrees;
  /**
   * The one folder `directories` stand for in the checkout that served the page, or undefined when
   * they do not agree. Every worktree of a project declares the same id, and discovery usually knows
   * only some of them, so the page's own checkout decides and a worktree's work stays on its branch.
   */
  const inServingCheckout = (
    directories: readonly string[],
    serving: string | undefined,
  ): string | undefined => {
    const to = serving === undefined ? undefined : checkout(serving);
    const moved = new Set(directories.map((d) => rebaseIntoCheckout(d, checkout(d), to)));
    return 1 === moved.size ? [...moved][0] : undefined;
  };
  const resolveRoot = (
    projectId: ProjectId | undefined,
    origin?: string,
    projectRoot?: string,
  ): ArtifactRoot => {
    const known = candidates();
    const locate = (url: string): string | undefined => {
      const page = servingDirectory(url);
      if (
        projectId === undefined ||
        projectRoot === undefined ||
        deps.assetDirectory === undefined
      ) {
        return page;
      }
      // Keep the page's own checkout when it belongs to this project. A backend can also
      // have a working directory outside every checkout of the project.
      if (page !== undefined) {
        const projects = known.filter((entry) => entry.projectId === projectId);
        if (
          projects.some(({ directory }) => samePath(directory, page) || isInside(directory, page))
        ) {
          return page;
        }
        const from = checkout(page);
        if (
          from !== undefined &&
          projects.some(({ directory }) => {
            const candidate = checkout(directory);
            return candidate !== undefined && samePath(candidate.commonDir, from.commonDir);
          })
        ) {
          return page;
        }
      }
      return deps.assetDirectory(url, projectId, projectRoot) ?? page;
    };
    // Asked at most once for each connection, and again for the next one: it can shell out, and a
    // port that moves to another worktree is a new connection whose work must move with it.
    let served: { directory: string | undefined } | undefined;
    const serving = (): string | undefined => {
      if (origin === undefined) {
        return undefined;
      }
      served ??= { directory: locate(origin) };
      return served.directory;
    };
    let resolved = resolveArtifactRoot({ projectId, candidates: known, daemonRoot });
    // Several checkouts declare this project — every git worktree carries the same committed
    // `.reticle.json`. Only now is the serving process looked up: it shells out, and the tie is the
    // one case where where the page was SERVED from is the deciding fact.
    if (resolved.reason === ArtifactRootReason.AMBIGUOUS && origin !== undefined) {
      resolved = resolveArtifactRoot({
        projectId,
        candidates: known,
        daemonRoot,
        servingDirectory: serving(),
      });
      // Worktrees nested in the main checkout (`.claude/worktrees/a`) are all candidates, and a page
      // served from another worktree is inside none of them. It fell back to the daemon's folder.
      const directory =
        resolved.reason === ArtifactRootReason.AMBIGUOUS
          ? inServingCheckout(resolved.candidates ?? [], serving())
          : undefined;
      if (directory !== undefined) {
        resolved = {
          root: join(directory, ReticleDir.ROOT),
          reason: ArtifactRootReason.MATCHED_PROJECT,
        };
      }
    }
    if (resolved.reason === ArtifactRootReason.MATCHED_PROJECT) {
      const project = dirname(resolved.root);
      const from = origin === undefined ? undefined : checkout(project);
      // Only a repository that HAS worktrees pays for the serving lookup.
      if (from === undefined || !hasWorktrees(from.commonDir)) {
        return resolved;
      }
      const moved = inServingCheckout([project], serving());
      return moved === undefined || moved === project
        ? resolved
        : { ...resolved, root: join(moved, ReticleDir.ROOT) };
    }
    // Could not name the project. The old code wrote into the daemon's directory anyway and said
    // nothing, which put `.reticle/` — journals included — into repositories nobody had
    // instrumented. Evidence still has to live somewhere, so it goes to the user's own
    // `~/.reticle/unmatched/<projectId>` instead, and the daemon says so rather than leaving
    // somebody to find the files.
    const root = unmatchedRoot({
      daemonRoot,
      daemonIsProject,
      home: homedir(),
      ...(daemonProjectId === undefined ? {} : { daemonProjectId }),
      ...(projectId === undefined ? {} : { projectId }),
      // Only reached when no project id survives the guard. Without it every app that never
      // stamped one shares a single directory -- and that directory holds the durable half, so one
      // app's learned expectations become another's.
      ...(origin === undefined ? {} : { origin }),
    });
    const key = `${projectId ?? ''}\u0000${resolved.reason}\u0000${root}`;
    if (root !== daemonRoot && !told.has(key)) {
      told.add(key);
      log('artifact_root_unmatched', {
        projectId: projectId ?? null,
        // The other half of the comparison, so a reader can tell "the daemon was a guest" from
        // "the daemon is in a DIFFERENT project" without reading the config files by hand.
        daemonProjectId: daemonProjectId ?? null,
        reason: resolved.reason,
        root,
        ...(resolved.candidates === undefined ? {} : { candidates: resolved.candidates }),
      });
    }
    // Named so the agent is told WHICH checkout's work is stranded: a clone serving the app was
    // never named, only the primary checkout's folders.
    const servedFrom = serving();
    return { ...resolved, root, ...(servedFrom === undefined ? {} : { serving: servedFrom }) };
  };
  /*
   * Absolute, ONCE, at the exit every caller goes through (#2429). A discovered or registered folder
   * written as a relative path, or a daemon started with a relative root, made every path under it
   * relative to the daemon's working folder. `screenshot.path` then named a file the agent's viewer,
   * which runs elsewhere, could not find.
   */
  return (projectId, origin, projectRoot) => {
    const found = resolveRoot(projectId, origin, projectRoot);
    return isAbsolute(found.root) ? found : { ...found, root: resolve(found.root) };
  };
}
