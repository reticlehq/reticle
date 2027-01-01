/**
 * Per-project cloud resolution for a SHARED daemon. One reticle MCP/daemon serves many projects; each
 * project declares its own cloud binding + sync policy in `<root>/.reticle/cloud.json`, and the SECRET
 * (the API key) lives once per user in `~/.reticle/credentials.json` (keyed by cloud project id) — never
 * in the repo. The daemon resolves "is cloud attached for THIS project, and what should I push where?"
 * from those two files, falling back to the global `RETICLE_CLOUD_*` env vars for the single-project /
 * CI case (backward compatible).
 *
 * Vercel-style split: `.reticle/cloud.json` is the safe-to-commit-but-gitignored binding, the key is a
 * user-level credential. "Cloud attached" = a valid link file AND a key for its project id (or env creds).
 */
import { join } from 'node:path';
import { DEFAULT_PLATFORM_URL, ReticleDir, ReticleEnv, mainCheckoutTwin } from '@reticlehq/core';
import { readTextOrUndefined, type FileSystemPort } from '@/memory/project/fs/fs-port.js';
import { resolveCloudConfig, type CloudConfig } from './cloud-sync.js';

/** `<reticleRoot>/cloud.json` — the project's cloud binding + sync policy (non-secret). */
/** Re-exported so the existing importers keep working; the string itself lives in core. */
export const CLOUD_LINK_FILE = ReticleDir.CLOUD_LINK_FILE;
/** `~/.reticle/credentials.json` — the user's per-cloud-project API keys (the only secret). */
export const CREDENTIALS_FILE = 'credentials.json';

/** What the daemon mirrors to the cloud for a project. Each surface is independently toggleable. */
interface SyncPolicy {
  /** Push verification-run artifacts to the dashboard Runs tab. */
  runs: boolean;
  /** Push per-flow project-memory outcomes (the regression history). */
  memory: boolean;
  /** Sync saved flow files (the shared regression suite). */
  flows: boolean;
  /**
   * Push bug capsules — the minimal failing flow for a defect, plus its evidence.
   *
   * Its OWN toggle rather than riding on `flows`, because it carries more than a flow does: a
   * capsule's blast radius names the requests and store keys an action touched WITHOUT declaring
   * them, which is app data and the reason the artifact is worth anything. Somebody who chose to
   * share a regression suite has not thereby chosen to share that, and this interface already
   * promises each surface is independently toggleable.
   *
   * Defaults ON, like the other three: the capsule is the only artifact that lets a teammate make
   * the bug happen again, and a defect nobody else can reproduce is a defect nobody else can fix.
   */
  capsules: boolean;
  /**
   * Push each run's step screenshots after the run. Follows `runs` when the link does not say:
   * a project that keeps its runs local has not agreed to send pictures of its pages either.
   */
  screenshots: boolean;
  /**
   * Push the frames filmed between steps (about one a second while Reticle drives a tab), which the
   * dashboard plays as the run's video. Follows `screenshots` when the link does not say.
   */
  video: boolean;
  /**
   * Upload the episode log (every tool call and its whole result). Never a default and never
   * inherited from another switch: only `"episodes": true` here, and even then only to a workspace
   * that consented to share its data. See `episodesMaySync`.
   */
  episodes?: boolean;
}
const DEFAULT_SYNC_POLICY: SyncPolicy = {
  runs: true,
  memory: true,
  flows: true,
  capsules: true,
  screenshots: true,
  video: true,
};

/** Where a verification actually executes. Reserved for the hosted-runner path; default local. */
export const VerifyMode = { LOCAL: 'local', SERVER: 'server' } as const;
export type VerifyMode = (typeof VerifyMode)[keyof typeof VerifyMode];

/** The resolved cloud picture for one project. `config === null` ⇒ cloud NOT attached (stay 100% local). */
export interface ProjectCloud {
  config: CloudConfig | null;
  policy: SyncPolicy;
  verify: VerifyMode;
  /** The cloud project id this project is linked to (for display/logging); null when env-fallback. */
  projectId: string | null;
  /** The link as one key, cloud + workspace + project (`credentialSlot`); absent when env-fallback. */
  link?: string;
  /** Why `config` is null, in words a person can act on. Absent when attached. */
  reason?: string;
  /** Attached, but not with the key the caller exported: said, never silent. */
  note?: string;
}

interface CloudLink {
  projectId: string;
  /** Which tenant this binding belongs to. Absent in a cloud.json written before org-scoped slots. */
  orgId: string | undefined;
  url: string;
  sync: Partial<SyncPolicy>;
  verify: VerifyMode;
}

const asBool = (v: unknown, fallback: boolean): boolean => ('boolean' === typeof v ? v : fallback);

/** Read + JSON-parse a file, or null on any problem (missing/malformed) — never throws. */
async function readJson(fs: FileSystemPort, path: string): Promise<unknown> {
  try {
    if (!(await fs.exists(path))) {
      return null;
    }
    return JSON.parse(await fs.readFile(path));
  } catch {
    return null;
  }
}

/** Validate the shape of `.reticle/cloud.json`. Requires projectId + url; policy/verify default in. */
function parseLink(raw: unknown): CloudLink | null {
  if (typeof raw !== 'object' || null === raw) {
    return null;
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.projectId !== 'string' || 0 === o.projectId.length) {
    return null;
  }
  if (typeof o.url !== 'string' || 0 === o.url.length) {
    return null;
  }
  const sync =
    'object' === typeof o.sync && o.sync !== null ? (o.sync as Record<string, unknown>) : {};
  return {
    projectId: o.projectId,
    orgId: 'string' === typeof o.orgId && o.orgId.length > 0 ? o.orgId : undefined,
    url: o.url,
    sync: {
      runs: asBool(sync.runs, DEFAULT_SYNC_POLICY.runs),
      memory: asBool(sync.memory, DEFAULT_SYNC_POLICY.memory),
      flows: asBool(sync.flows, DEFAULT_SYNC_POLICY.flows),
      capsules: asBool(sync.capsules, DEFAULT_SYNC_POLICY.capsules),
      screenshots: asBool(sync.screenshots, asBool(sync.runs, DEFAULT_SYNC_POLICY.screenshots)),
      video: asBool(
        sync.video,
        asBool(sync.screenshots, asBool(sync.runs, DEFAULT_SYNC_POLICY.video)),
      ),
      ...(true === sync.episodes ? { episodes: true } : {}),
    },
    verify: o.verify === VerifyMode.SERVER ? VerifyMode.SERVER : VerifyMode.LOCAL,
  };
}

/** Look up the API key for a cloud project id in the user credentials map. */
/**
 * The API key this machine holds for one project ON ONE CLOUD.
 *
 * The store used to be keyed by cloud project id ALONE, which collides in the case that is not rare
 * at all — it is the default. `reticle link` names every project "default", so a repo linked to a
 * self-hosted install and a repo linked to the hosted service both claim the slot `default`, and
 * whichever was linked last wins. Measured: two repos on one machine, and the production key was
 * being sent to a localhost server, which answered 401.
 *
 * That is the same class of defect as sending a session token to a host that did not issue it, and
 * it deserves the same answer: a credential is scoped to the cloud that minted it, and no credential
 * at all is better than one belonging to somewhere else.
 *
 * Two shapes are accepted. `{ key, url }` is what is written now and is checked against the URL
 * being dialled. A bare string is the legacy shape and has no URL to check. It is honoured only for
 * the hosted cloud: a repo's `cloud.json` names any host, and the key went there (#2512).
 * Re-linking upgrades a repo to the safe shape.
 */
export const credentialSlot = (url: string, projectId: string, orgId?: string): string =>
  orgId === undefined || 0 === orgId.length
    ? `${normalizeCloudUrl(url)}::${projectId}`
    : `${normalizeCloudUrl(url)}::org::${orgId}::${projectId}`;

function credentialFor(
  raw: unknown,
  projectId: string,
  url: string,
  orgId?: string,
): string | null {
  if (typeof raw !== 'object' || null === raw) {
    return null;
  }
  const store = raw as Record<string, unknown>;
  /*
   * The ORG slot first, because cloud + project is still not an identity.
   *
   * `link` names every project "default", so two ACCOUNTS on one cloud both claimed the slot
   * `<url>::default` and the last link won: a new workspace could be handed a stored key belonging
   * to another organisation — valid, so every validation passed, and every run it pushed would land
   * in a stranger's dashboard. Keying by cloud fixed two clouds colliding; only keying by ORG fixes
   * two tenants colliding.
   */
  const orgScoped = orgId === undefined ? undefined : store[credentialSlot(url, projectId, orgId)];
  if ('string' === typeof orgScoped && orgScoped.length > 0) {
    return orgScoped;
  }
  /*
   * Then the cloud+project slot, which is what every repo linked before this change still holds. It
   * is ambiguous between tenants by construction, which is why it is consulted second and why the
   * writer above stopped producing it as the only entry.
   */
  const composite = store[credentialSlot(url, projectId)];
  if ('string' === typeof composite && composite.length > 0) {
    return composite;
  }
  const entry = store[projectId];
  // A legacy slot names no cloud. It goes only to the hosted cloud, never to a host that a repo's
  // `cloud.json` names (#2512). A self-hosted repo with an old slot runs `reticle connect` once.
  const hosted = normalizeCloudUrl(url) === normalizeCloudUrl(DEFAULT_PLATFORM_URL);
  if ('string' === typeof entry) {
    return hosted && entry.length > 0 ? entry : null;
  }
  if (typeof entry !== 'object' || null === entry) {
    return null;
  }
  const record = entry as Record<string, unknown>;
  const key = record['key'];
  const forUrl = record['url'];
  if ('string' !== typeof key || 0 === key.length) {
    return null;
  }
  if ('string' !== typeof forUrl && !hosted) {
    return null;
  }
  // A credential stamped with a DIFFERENT cloud is not this project's credential, however much the
  // project ids match. Refuse rather than dial somewhere with somebody else's key.
  if ('string' === typeof forUrl && normalizeCloudUrl(forUrl) !== normalizeCloudUrl(url)) {
    return null;
  }
  return key;
}

/** Trailing slashes are not identity: `https://x/` and `https://x` are one cloud. */
const normalizeCloudUrl = (url: string): string => url.replace(/\/+$/, '');

/**
 * A linked worktree's link, read from its main checkout. `.reticle/` is often git-ignored, so a new
 * worktree has no `cloud.json`, and `reticle connect` once in the main checkout must cover it.
 */
async function linkOfMainCheckout(
  fs: FileSystemPort,
  reticleRoot: string,
): Promise<ReturnType<typeof parseLink>> {
  const twin = mainCheckoutTwin(reticleRoot, readTextOrUndefined);
  return twin === undefined ? null : parseLink(await readJson(fs, join(twin, CLOUD_LINK_FILE)));
}

/**
 * Resolve the cloud picture for a project rooted at `reticleRoot`. Reads the project's link file + the
 * user credential store, else the env key; if the project isn't linked (no cloud.json), the env creds
 * are the whole story (the single-project / CI flow). `homeDir` is injected (testable; `os.homedir()` at call).
 */
export async function resolveProjectCloud(
  fs: FileSystemPort,
  reticleRoot: string,
  homeDir: string,
  env: NodeJS.ProcessEnv,
): Promise<ProjectCloud> {
  const link =
    parseLink(await readJson(fs, join(reticleRoot, CLOUD_LINK_FILE))) ??
    (await linkOfMainCheckout(fs, reticleRoot));
  if (null === link) {
    // No per-project link → the env vars are the whole story (legacy single-project / CI behaviour).
    const config = resolveCloudConfig(env);
    return {
      config,
      policy: DEFAULT_SYNC_POLICY,
      verify: VerifyMode.LOCAL,
      projectId: null,
      ...(null === config
        ? { reason: 'cloud not attached here: run `reticle connect`, or set RETICLE_API_KEY' }
        : {}),
    };
  }
  const policy: SyncPolicy = {
    runs: link.sync.runs ?? DEFAULT_SYNC_POLICY.runs,
    memory: link.sync.memory ?? DEFAULT_SYNC_POLICY.memory,
    flows: link.sync.flows ?? DEFAULT_SYNC_POLICY.flows,
    capsules: link.sync.capsules ?? DEFAULT_SYNC_POLICY.capsules,
    screenshots: link.sync.screenshots ?? DEFAULT_SYNC_POLICY.screenshots,
    video: link.sync.video ?? DEFAULT_SYNC_POLICY.video,
    ...(true === link.sync.episodes ? { episodes: true } : {}),
  };
  const stored = credentialFor(
    await readJson(fs, join(homeDir, ReticleDir.ROOT, CREDENTIALS_FILE)),
    link.projectId,
    link.url,
    link.orgId,
  );
  /*
   * No stored key, so the environment's — which is the whole of CI: `cloud.json` is committed, a
   * CI clone is therefore linked, and it has no keystore. Only when the environment's key is FOR
   * this link's host (its URL, else the hosted default): a key exported for one cloud is not a
   * credential for a repo linked to another, the same rule `credentialFor` applies to stored keys.
   */
  const fromEnv = resolveCloudConfig(env);
  const key =
    stored ??
    (fromEnv !== null && fromEnv.url === normalizeCloudUrl(link.url) ? fromEnv.apiKey : null);
  const linkedUrl = normalizeCloudUrl(link.url);
  const config: CloudConfig | null = key !== null ? { url: linkedUrl, apiKey: key } : null;
  const reason =
    config !== null
      ? undefined
      : fromEnv !== null
        ? `this repo is linked to ${linkedUrl}, and RETICLE_API_KEY is set for ${fromEnv.url}: ` +
          `set RETICLE_CLOUD_URL=${linkedUrl} to use that key here, or run \`reticle connect\` for it`
        : `this repo is linked to ${linkedUrl}, and this machine has no key for it: run ` +
          '`reticle connect`, or set RETICLE_API_KEY' +
          (DEFAULT_PLATFORM_URL === linkedUrl ? '' : ` with RETICLE_CLOUD_URL=${linkedUrl}`);
  const note =
    stored !== null && fromEnv !== null && fromEnv.apiKey !== stored
      ? `RETICLE_API_KEY is set, but this repo uses the key \`reticle connect\` stored for it: ` +
        'a stored key wins over the environment, so the exported key was not used'
      : undefined;
  return {
    config,
    policy,
    verify: link.verify,
    projectId: link.projectId,
    link: credentialSlot(link.url, link.projectId, link.orgId),
    ...(reason === undefined ? {} : { reason }),
    ...(note === undefined ? {} : { note }),
  };
}

/**
 * The linked credential, as a port the tool surface can be handed.
 *
 * Lives here, beside the resolver it wraps, rather than in the daemon bootstrap: `index.ts` sits
 * exactly on the thousand-line cap, so a caller that needs this in three lines has to put those
 * three lines somewhere they belong. The harness reads it so a machine that has run `reticle link`
 * needs no exported key — see `withLinkedCredential`.
 */
export const linkedCloudPort =
  (fs: FileSystemPort, reticleRoot: string, homeDir: string, env: NodeJS.ProcessEnv) =>
  async (root?: string): Promise<CloudConfig | null> =>
    (await resolveProjectCloud(fs, root ?? reticleRoot, homeDir, env)).config;

/** The platform and key a tab's own project resolves to, or undefined when it is not linked. */
export const sessionCloudPort =
  (fs: FileSystemPort, homeDir: string, env: NodeJS.ProcessEnv, rootOf: (id: string) => string) =>
  async (sessionId: string): Promise<CloudConfig | undefined> =>
    (await resolveProjectCloud(fs, rootOf(sessionId), homeDir, env)).config ?? undefined;

/**
 * The credential for pushing RUNS, or null when this project opted out with `sync.runs: false`.
 * `reticle verify` used the port above and pushed its run and progress regardless of the opt-out.
 */
export const linkedRunsCloudPort =
  (fs: FileSystemPort, reticleRoot: string, homeDir: string, env: NodeJS.ProcessEnv) =>
  async (): Promise<CloudConfig | null> => {
    const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);
    return cloud.policy.runs ? cloud.config : null;
  };

/**
 * The environment with this project's resolved credential written into it, for the readers that
 * take an env record (the panel's model config and harness switch). Handed `process.env` alone,
 * they never saw a key `reticle link` had stored. Resolved per call, so a link made mid-session
 * takes effect without a restart.
 */
export const platformEnvPort =
  (fs: FileSystemPort, reticleRoot: string, homeDir: string, env: NodeJS.ProcessEnv) =>
  async (): Promise<NodeJS.ProcessEnv> => {
    const config = (await resolveProjectCloud(fs, reticleRoot, homeDir, env)).config;
    return null === config
      ? env
      : { ...env, [ReticleEnv.API_KEY]: config.apiKey, [ReticleEnv.CLOUD_URL]: config.url };
  };
