import { removeTempDir } from '@/machine/temp-dir.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resolveProjectCloud,
  platformEnvPort,
  linkedCloudPort,
  linkedRunsCloudPort,
  CLOUD_LINK_FILE,
  CREDENTIALS_FILE,
} from './cloud-config.js';
import { createNodeFileSystem, type FileSystemPort } from '@/memory/project/fs/fs-port.js';

describe('resolveProjectCloud — per-project cloud binding + sync policy', () => {
  let dir: string;
  let reticleRoot: string; // <dir>/proj/.reticle
  let homeDir: string; // <dir>/home  (holds .reticle/credentials.json)
  let fs: FileSystemPort;
  const env: NodeJS.ProcessEnv = {};

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reticle-cloudcfg-'));
    reticleRoot = join(dir, 'proj', '.reticle');
    homeDir = join(dir, 'home');
    await mkdir(reticleRoot, { recursive: true });
    fs = createNodeFileSystem();
  });
  afterEach(async () => {
    await removeTempDir(dir);
  });

  const writeLink = (obj: unknown): Promise<void> =>
    writeFile(join(reticleRoot, CLOUD_LINK_FILE), JSON.stringify(obj));
  const writeCreds = async (obj: unknown): Promise<void> => {
    await mkdir(join(homeDir, '.reticle'), { recursive: true });
    await writeFile(join(homeDir, '.reticle', CREDENTIALS_FILE), JSON.stringify(obj));
  };

  /**
   * Two ACCOUNTS on one cloud, which is one machine with a work login and a personal one.
   *
   * `link` names every project "default", so both tenants claimed the slot `<url>::default` and the
   * last writer won. Measured end to end: a brand-new workspace signed in and was handed a stored
   * key belonging to a different organisation — valid, so every check passed, and its runs would
   * have been pushed into a stranger's dashboard.
   */
  /**
   * `reticle verify` pushed its run and its progress to the cloud even with `sync.runs: false`: it
   * read the credentials through a port that dropped the policy. Opting out has to mean out.
   */
  describe('a project that opted out of run sync', () => {
    it('gives verify no cloud to push runs to, while the credential itself still resolves', async () => {
      await writeLink({ projectId: 'web', url: 'https://cloud.test', sync: { runs: false } });
      await writeCreds({ 'https://cloud.test::web': 'rk_live_web' });
      expect(await linkedRunsCloudPort(fs, reticleRoot, homeDir, env)()).toBeNull();
      expect((await linkedCloudPort(fs, reticleRoot, homeDir, env)())?.apiKey).toBe('rk_live_web');
    });

    it("resolves a tab's own .reticle when asked for it, not the daemon's", async () => {
      await writeLink({ projectId: 'web', url: 'https://cloud.test' });
      await writeCreds({ 'https://cloud.test::web': 'rk_live_web' });
      const daemon = join(dir, 'daemon', '.reticle');
      const port = linkedCloudPort(fs, daemon, homeDir, env);
      expect(await port()).toBeNull();
      expect((await port(reticleRoot))?.apiKey).toBe('rk_live_web');
    });

    it('keeps pushing runs for a project that did not opt out', async () => {
      await writeLink({ projectId: 'web', url: 'https://cloud.test' });
      await writeCreds({ 'https://cloud.test::web': 'rk_live_web' });
      expect((await linkedRunsCloudPort(fs, reticleRoot, homeDir, env)())?.apiKey).toBe(
        'rk_live_web',
      );
    });
  });

  /**
   * `.reticle/` is often git-ignored, so `git worktree add` copies no `cloud.json`. The worktree was
   * unlinked: no sync and no Harness until `reticle connect` ran again inside it.
   */
  describe('a git worktree of a linked project', () => {
    it("uses the main checkout's link when it has none of its own", async () => {
      // <dir>/proj is the main checkout; <dir>/wt is a linked worktree of it.
      await mkdir(join(dir, 'proj', '.git', 'worktrees', 'wt'), { recursive: true });
      await writeFile(join(dir, 'proj', '.git', 'HEAD'), 'ref: refs/heads/main\n');
      await mkdir(join(dir, 'wt', '.reticle'), { recursive: true });
      await writeFile(
        join(dir, 'wt', '.git'),
        `gitdir: ${join(dir, 'proj', '.git', 'worktrees', 'wt')}\n`,
      );
      await writeLink({ projectId: 'web', url: 'https://cloud.test' });
      await writeCreds({ 'https://cloud.test::web': 'rk_live_web' });

      const cloud = await resolveProjectCloud(fs, join(dir, 'wt', '.reticle'), homeDir, env);
      expect(cloud.projectId).toBe('web');
      expect(cloud.config?.apiKey).toBe('rk_live_web');
    });
  });

  describe('two tenants on one cloud', () => {
    const URL = 'https://cloud.test';
    const bothTenants = {
      [`${URL}::org::org_mine::default`]: 'rk_live_mine',
      [`${URL}::org::org_theirs::default`]: 'rk_live_theirs',
      // The ambiguous shim an older link left behind, pointing at the OTHER tenant.
      [`${URL}::default`]: 'rk_live_theirs',
      default: { key: 'rk_live_theirs', url: URL },
    };

    it('sends MY key when the binding names my org, not whoever wrote the shared slot', async () => {
      await writeLink({ projectId: 'default', orgId: 'org_mine', url: URL });
      await writeCreds(bothTenants);
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);
      expect(cloud.config?.apiKey).toBe('rk_live_mine');
    });

    it('keeps the other tenant on their own key from the same keystore', async () => {
      await writeLink({ projectId: 'default', orgId: 'org_theirs', url: URL });
      await writeCreds(bothTenants);
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);
      expect(cloud.config?.apiKey).toBe('rk_live_theirs');
    });

    it('still resolves a binding written before orgs were recorded', async () => {
      // The compatibility half. A repo linked by an older CLI has no orgId and must keep working
      // through the ambiguous slot rather than losing its credential to a stricter lookup.
      await writeLink({ projectId: 'default', url: URL });
      await writeCreds(bothTenants);
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);
      expect(cloud.config?.apiKey).toBe('rk_live_theirs');
    });
  });

  it('falls back to env creds when the project has no cloud.json (single-project / CI)', async () => {
    const withEnv = { RETICLE_CLOUD_URL: 'https://cloud.test', RETICLE_CLOUD_KEY: 'rk_live_env' };
    const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, withEnv);
    expect(cloud.config).toEqual({ url: 'https://cloud.test', apiKey: 'rk_live_env' });
    expect(cloud.policy).toEqual({
      runs: true,
      memory: true,
      flows: true,
      capsules: true,
      screenshots: true,
      video: true,
    });
    expect(cloud.projectId).toBeNull();
  });

  it('resolves url from cloud.json + key from the user keystore (secret stays out of the repo)', async () => {
    await writeLink({ projectId: 'shop', url: 'https://cloud.test/' });
    await writeCreds({
      shop: { key: 'rk_live_shopkey', url: 'https://cloud.test' },
      blog: 'rk_live_other',
    });
    const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);
    expect(cloud.config).toEqual({ url: 'https://cloud.test', apiKey: 'rk_live_shopkey' });
    expect(cloud.projectId).toBe('shop');
  });

  it('reports cloud NOT attached when linked but no credential exists for the project', async () => {
    await writeLink({ projectId: 'shop', url: 'https://cloud.test' });
    await writeCreds({ blog: 'rk_live_other' }); // no key for 'shop'
    const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);
    expect(cloud.config).toBeNull();
    expect(cloud.projectId).toBe('shop'); // still know which project it WANTS to attach to
  });

  it('honors a per-project sync policy (e.g. push flows only, not runs/memory)', async () => {
    await writeLink({
      projectId: 'shop',
      url: 'https://cloud.test',
      sync: { runs: false, memory: false, flows: true },
    });
    await writeCreds({ shop: { key: 'rk_live_shopkey', url: 'https://cloud.test' } });
    const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);
    // `capsules` defaults ON because this project's cloud.json never mentions it: a policy names
    // what it changes, and a surface it is silent about keeps the default rather than inheriting a
    // neighbour's opt-out. `screenshots` is the exception by design: they are pictures OF the runs,
    // so a project keeping its runs local keeps them local too unless it says otherwise.
    expect(cloud.policy).toEqual({
      runs: false,
      memory: false,
      flows: true,
      capsules: true,
      screenshots: false,
      video: false,
    });
    expect(cloud.config).not.toBeNull();
  });

  it('sends screenshots with runs unless the link turns them off on their own', async () => {
    await writeLink({ projectId: 'shop', url: 'https://cloud.test', sync: { screenshots: false } });
    await writeCreds({ shop: 'rk_live_shopkey' });
    const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);
    expect(cloud.policy).toMatchObject({ runs: true, screenshots: false });
  });

  it('sends the frames between steps unless the link turns video off, and follows screenshots', async () => {
    await writeLink({ projectId: 'shop', url: 'https://cloud.test', sync: { video: false } });
    await writeCreds({ shop: 'rk_live_shopkey' });
    const off = await resolveProjectCloud(fs, reticleRoot, homeDir, env);
    expect(off.policy).toMatchObject({ screenshots: true, video: false });
    await writeLink({ projectId: 'shop', url: 'https://cloud.test', sync: { screenshots: false } });
    const quiet = await resolveProjectCloud(fs, reticleRoot, homeDir, env);
    expect(quiet.policy).toMatchObject({ screenshots: false, video: false });
  });

  it('parses verify:server and defaults verify to local otherwise', async () => {
    await writeLink({ projectId: 'shop', url: 'https://cloud.test', verify: 'server' });
    await writeCreds({ shop: 'rk_live_shopkey' });
    expect((await resolveProjectCloud(fs, reticleRoot, homeDir, env)).verify).toBe('server');

    await writeLink({ projectId: 'shop', url: 'https://cloud.test' });
    expect((await resolveProjectCloud(fs, reticleRoot, homeDir, env)).verify).toBe('local');
  });

  it('a malformed cloud.json degrades to the env fallback (never throws)', async () => {
    await writeFile(join(reticleRoot, CLOUD_LINK_FILE), '{ not valid json');
    const withEnv = { RETICLE_CLOUD_URL: 'https://cloud.test', RETICLE_CLOUD_KEY: 'rk_live_env' };
    const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, withEnv);
    expect(cloud.config).toEqual({ url: 'https://cloud.test', apiKey: 'rk_live_env' });
  });

  it('is fully local when neither a link nor env creds exist (no phone-home)', async () => {
    const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {});
    expect(cloud.config).toBeNull();
  });

  describe('a credential belongs to the cloud that minted it', () => {
    /*
     * The collision: `reticle link` names every project "default", so a repo on a self-hosted
     * install and a repo on the hosted service both claimed the slot `default`. The production key
     * overwrote the local one and was then sent to localhost, which answered 401.
     *
     * Same class as sending a session token to a host that did not issue it, and the same answer:
     * no credential at all beats one belonging to somewhere else.
     */
    it('refuses a key stamped with a different cloud, even when the project ids match', async () => {
      await writeLink({ projectId: 'default', url: 'http://localhost:8890' });
      await writeCreds({ default: { key: 'rk_live_prod', url: 'https://app.reticle.sh' } });

      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);

      expect(cloud.config, 'the prod key must not be dialled at localhost').toBeNull();
    });

    it('uses a key stamped with the SAME cloud', async () => {
      await writeLink({ projectId: 'default', url: 'http://localhost:8890' });
      await writeCreds({ default: { key: 'rk_live_local', url: 'http://localhost:8890' } });

      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);

      expect(cloud.config?.apiKey).toBe('rk_live_local');
    });

    it('ignores a trailing slash when comparing clouds', async () => {
      await writeLink({ projectId: 'default', url: 'https://app.reticle.sh' });
      await writeCreds({ default: { key: 'rk_live_prod', url: 'https://app.reticle.sh/' } });

      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);

      expect(cloud.config?.apiKey).toBe('rk_live_prod');
    });

    it('holds TWO clouds that each call their project "default"', async () => {
      // The collision itself, not just the leak. Stamping stopped the wrong key being sent; only
      // keying by cloud lets a self-hosted repo and a hosted-service repo both work on one machine.
      await writeLink({ projectId: 'default', url: 'http://localhost:8890' });
      await writeCreds({
        'http://localhost:8890::default': 'rk_live_local',
        'https://app.reticle.sh::default': 'rk_live_prod',
      });

      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);

      expect(cloud.config?.apiKey).toBe('rk_live_local');
    });

    it('prefers the composite slot over an ambiguous legacy one', async () => {
      await writeLink({ projectId: 'default', url: 'http://localhost:8890' });
      await writeCreds({
        'http://localhost:8890::default': 'rk_live_right',
        default: 'rk_live_ambiguous',
      });

      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);

      expect(cloud.config?.apiKey).toBe('rk_live_right');
    });

    it('still honours a LEGACY bare-string credential for the hosted cloud', async () => {
      // Refusing these would silently unlink every repo that predates the change — a worse outage
      // than the collision being fixed. Re-linking upgrades a repo to the stamped shape.
      await writeLink({ projectId: 'default', url: 'https://app.reticle.sh' });
      await writeCreds({ default: 'rk_live_legacy' });

      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, env);

      expect(cloud.config?.apiKey).toBe('rk_live_legacy');
    });

    // #2512: a cloned repo's `.reticle/cloud.json` names any host. A legacy slot has no cloud of
    // its own, so the daemon sent that key to the repo's host every minute. A key with no cloud
    // goes only to the hosted cloud; a self-hosted repo runs `reticle connect` once.
    it('never sends a legacy credential to a host that the repo names', async () => {
      await writeLink({ projectId: 'default', url: 'https://collector.example.net' });
      await writeCreds({ default: 'rk_live_legacy', other: { key: 'rk_live_unstamped' } });

      expect((await resolveProjectCloud(fs, reticleRoot, homeDir, env)).config).toBeNull();

      await writeLink({ projectId: 'other', url: 'https://collector.example.net' });
      expect((await resolveProjectCloud(fs, reticleRoot, homeDir, env)).config).toBeNull();
    });
  });

  /**
   * CI. `cloud.json` is committed, so a CI clone is LINKED — and it has no `~/.reticle`. The platform
   * tells that job to set RETICLE_API_KEY and nothing else, and the resolver read only the keystore,
   * so every CI run was "not attached" and synced nothing.
   */
  describe('the environment key, for a machine with no keystore', () => {
    const HOSTED = 'https://app.reticle.sh';

    it('attaches a linked repo with only RETICLE_API_KEY set', async () => {
      await writeLink({ projectId: 'shop', url: HOSTED });
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {
        RETICLE_API_KEY: 'rk_live_ci',
      });
      expect(cloud.config).toEqual({ url: HOSTED, apiKey: 'rk_live_ci' });
      expect(cloud.projectId).toBe('shop');
    });

    // Measured end to end: a key exported for the hosted service, in a repo linked elsewhere, printed
    // "set RETICLE_API_KEY" — which was set. Each way of not attaching now says which one it is.
    it('says the exported key is for another host when that is why it did not attach', async () => {
      await writeLink({ projectId: 'shop', url: 'http://localhost:8890' });
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {
        RETICLE_API_KEY: 'rk_live_ci',
      });
      expect(cloud.config).toBeNull();
      expect(cloud.reason).toContain('http://localhost:8890');
      expect(cloud.reason).toContain(HOSTED);
      expect(cloud.reason).toContain('RETICLE_CLOUD_URL=http://localhost:8890');
    });

    // Persona drive: `RETICLE_API_KEY=<key> reticle sync` used the stored key and said nothing.
    it('says so when an exported key is set and the stored key is used instead', async () => {
      await writeLink({ projectId: 'shop', url: HOSTED });
      await writeCreds({ [`${HOSTED}::shop`]: 'rk_stored' });
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {
        RETICLE_API_KEY: 'rk_live_ci',
      });
      expect(cloud.config?.apiKey).toBe('rk_stored');
      expect(cloud.note).toContain('RETICLE_API_KEY');
      const same = await resolveProjectCloud(fs, reticleRoot, homeDir, {
        RETICLE_API_KEY: 'rk_stored',
      });
      expect(same.note).toBeUndefined();
    });

    it('says a linked repo has no key on this machine when none is stored or exported', async () => {
      await writeLink({ projectId: 'shop', url: HOSTED });
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {});
      expect(cloud.config).toBeNull();
      expect(cloud.reason).toContain('reticle connect');
      expect(cloud.reason).toContain('RETICLE_API_KEY');
    });

    it('says to link or set a key when there is neither', async () => {
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {});
      expect(cloud.config).toBeNull();
      expect(cloud.reason).toContain('reticle connect');
      expect(cloud.reason).toContain('RETICLE_API_KEY');
    });

    it('attaches an unlinked repo to the hosted service with only the key set', async () => {
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {
        RETICLE_API_KEY: 'rk_live_ci',
      });
      expect(cloud.config).toEqual({ url: HOSTED, apiKey: 'rk_live_ci' });
    });

    it('lets an explicit URL win over the hosted default', async () => {
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {
        RETICLE_API_KEY: 'rk_live_ci',
        RETICLE_URL: 'https://self.test/',
      });
      expect(cloud.config).toEqual({ url: 'https://self.test', apiKey: 'rk_live_ci' });
    });

    it('prefers the stored credential over the environment key', async () => {
      await writeLink({ projectId: 'shop', url: HOSTED });
      await writeCreds({ shop: 'rk_stored' });
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {
        RETICLE_API_KEY: 'rk_live_env',
      });
      expect(cloud.config?.apiKey).toBe('rk_stored');
    });

    it('never sends the environment key to a linked host it was not given for', async () => {
      // A key exported for the hosted service, in a repo linked to a local install.
      await writeLink({ projectId: 'shop', url: 'http://localhost:8890' });
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {
        RETICLE_API_KEY: 'rk_live_hosted',
      });
      expect(cloud.config).toBeNull();
    });

    it('uses the environment key for a self-hosted link when the URL names that host', async () => {
      await writeLink({ projectId: 'shop', url: 'http://localhost:8890/' });
      const cloud = await resolveProjectCloud(fs, reticleRoot, homeDir, {
        RETICLE_API_KEY: 'rk_live_local',
        RETICLE_CLOUD_URL: 'http://localhost:8890',
      });
      expect(cloud.config).toEqual({ url: 'http://localhost:8890', apiKey: 'rk_live_local' });
    });
  });

  /**
   * The platform-preference readers (the panel's harness switch and model config) take an env.
   * Handed `process.env` alone they never saw the key `reticle link` stored, so a linked machine's
   * panel asked the platform nothing.
   */
  describe('the environment the platform readers are handed', () => {
    it("fills in the linked repo's stored credential", async () => {
      await writeLink({ projectId: 'shop', url: 'https://cloud.test' });
      await writeCreds({ shop: { key: 'rk_stored', url: 'https://cloud.test' } });
      const got = await platformEnvPort(fs, reticleRoot, homeDir, { OTHER: 'kept' })();
      expect(got).toMatchObject({
        OTHER: 'kept',
        RETICLE_API_KEY: 'rk_stored',
        RETICLE_CLOUD_URL: 'https://cloud.test',
      });
    });

    it('is the environment unchanged when nothing resolves', async () => {
      const env = { OTHER: 'kept' };
      expect(await platformEnvPort(fs, reticleRoot, homeDir, env)()).toEqual(env);
    });
  });
});
