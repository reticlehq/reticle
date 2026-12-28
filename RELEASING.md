# Releasing

How versions are decided, cut, and announced. If you're contributing, the only part you need is [Changelog entries](#changelog-entries).

## Versioning

Every published `@reticlehq/*` package shares **one version, bumped in lockstep** — `core`, `browser`, and `server` speak the same wire contract, so a user pairing `browser@2.2.1` with `server@2.3.0` is a support question we don't want. One number means "these were tested together".

**`open-verification` is deliberately outside that.** It carries no scope because it is the protocol, not our implementation of it, and its version answers to the specification rather than to this release train — package major tracks `OVP_VERSION`, held there by a test in the package and by the `NOT_LOCKSTEPPED` exclusion in `scripts/set-version.mjs`. It rode the lockstep until 3.1.0 and published an rc claiming two majors it had never taken; it is `1.0.0` now and moves on its own. Bumping the monorepo does not bump it, and `pnpm -r publish` still publishes it because the dependents pin it by exact version at pack time. The package is expected to move to its own repository; when it does, this exclusion and the guard beside it are what make that a relocation rather than a renumbering.

[SemVer](https://semver.org), where the public surface is: the MCP tool names and their input/output shapes, the wire contract in `@reticlehq/core`, the exported API of each package, the `reticle` CLI flags, and the on-disk flow/journal format.

- **patch** — bug fix, a new false-green class caught, docs, perf.
- **minor** — a new tool, a new predicate kind, a new adapter, a new CLI flag. Additive: existing calls behave identically.
- **major** — a tool renamed or removed, an output field removed, a wire message changed incompatibly, a saved flow that no longer replays. Ships with a [MIGRATION.md](MIGRATION.md) entry.

A deprecation gets one minor release of warning before removal in the next major.

## Cadence

- **Minor — roughly monthly**, when there's something worth shipping. Cut on a Tuesday, never on a Friday.
- **Patch — whenever a fix is ready.** No batching; a fix sitting in `main` helps nobody.
- **Major — rarely, announced ahead.** The tracking issue goes up at least two weeks before the tag, so users can object while it's still cheap.

The date is not the commitment; the shipped-and-green build is. A quiet month means a quiet month.

## Changelog entries

Any user-facing change adds its entry **in the same PR** — that's what makes cutting a release a 10-minute job instead of an archaeology session. Write it for someone who hits the bug, not for someone reading the diff: what was wrong, what it cost them, what it does now.

The entry goes in a **new file under [`.changes/`](.changes/README.md)**, not into `CHANGELOG.md`:

```md
<!-- .changes/856-navigate-timeout.md -->

### Fixed

- **`@reticlehq/server` — `reticle_navigate` gave up at 5s and called it a failed navigation.** …
```

Same policy, different mechanism. `CHANGELOG.md` was the largest merge-conflict source in the repo — 23 of 42 open PRs edited it and 11 of those were conflicting, every one of them two branches appending to `[Unreleased]` in the same place. Two PRs adding two files never conflict. The files are assembled into `CHANGELOG.md` at release time by `pnpm changelog:assemble`; the format and the rest of the rules are in [`.changes/README.md`](.changes/README.md).

## Cutting a release

```bash
git switch main && git pull                     # 1. green main, nothing local

pnpm format:check                               # 2. the gates. FIRST: it is the one CI enforces
pnpm lint && pnpm typecheck && pnpm test:unit   #    that `pnpm lint` does not run
pnpm test:smoke                                 #    real MCP/browser positive and negative verdicts
pnpm test:e2e                                   #    required for every release, not just tool changes
pnpm test:e2e:desktop                           #    Electron and a packaged Tauri binary; the web
                                                #    battery boots no desktop runtime and is blind to both
pnpm gate:conformance                           #    this implementation still answers the published
                                                #    specification correctly, on a browser AND a shell
pnpm gate:install                               #    ~15 min, and the only thing that can see what a
                                                #    user runs BEFORE their first session
pnpm gate:install-sandbox                       #    ~10 min, Docker: the published curl|sh installer on clean
                                                #    Linux machines (full, slim, Alpine, too-old Node, no Node, with a browser)
pnpm gate:worktrees                             #    ~20s: two agents in two git worktrees of one app each
                                                #    reach only their own tab, through the real daemon
pnpm lint:docs                                  #    every documented command still parses; see below
claude plugin validate ./plugins/reticle                 #    the published Claude Code plugin still resolves
npx skills add reticlehq/reticle -l             #    the published skills are all still discoverable

node scripts/set-version.mjs 3.2.0              # 3. every artifact that carries the number, in lockstep
pnpm install --lockfile-only                   #    …then reconcile the lockfile
```

**Then write this release's update notice** in `server/package.json`: `reticle.changelog` (one paragraph: what changed for a user, and a pointer to MIGRATION.md when there is a section for this release) and `reticle.breakingChanges` (one line per breaking change in THIS release, else `[]`). Every installed daemon reads both from npm and shows them as the update notice (`update-checker.ts`). Nothing else writes them, so a release that skips this step tells every user the previous release's news: 3.7.0 shipped with 3.6's text and its breaking change.

**Three of those gates were missing from this list until 2026-09-11**, and the two that matter most were the ones this release exists for: `gate:conformance`, which is the only check that this implementation still answers its own published specification, and `test:e2e:desktop`, which is the only one that starts a desktop runtime at all. `gate:install` was absent too, and it is the gate whose absence let a release ship a Next.js install that connected 0% of the time. A release checklist that names five gates while the repository has eight is a checklist that quietly narrows what "all gates green" means. `release-gates-are-listed.test.ts` now fails when a gate is added without a decision about whether a release needs it.

**The Rust crate is the last artifact and it is easy to forget**, which is not hypothetical: it sat at `0.1.0` from the day it was written until 2.11.0. `publish-crate.yml` publishes only when the version is ABSENT from crates.io, so every release found `0.1.0` already there, printed "nothing to do" and exited green — a silent no-op reporting success for months, while a desktop capture-path security fix sat undelivered and the docs told users to pin the build that had it. `crate-version-lockstep.test.ts` now fails the fast unit gate if the crate is forgotten, and `set-version.mjs` writes it along with every other site — so the guard is belt to the script's braces rather than the only thing standing between a release and nothing.

**Counts here are deliberately not written down.** This paragraph used to say "the twelfth artifact" and "the other 44 sites"; by 2026-09-11 it was thirteen npm packages plus the crate, and `--dry-run` reported 52 files. Both numbers were wrong and neither was load-bearing, and a stale count in the document somebody follows while cutting a release is how the crate came to sit at `0.1.0` for months in the first place. The two authorities are `pnpm -r publish --dry-run`, which lists exactly the packages that will be published, and `node scripts/set-version.mjs <version> --dry-run`, which lists exactly the files that will change. Read them rather than a sentence written on some earlier day.

`set-version.mjs` replaced three manual steps, one of which addressed `Cargo.toml` **by line number** (`sed '3s/…'`): adding a comment above `version` would have silently rewritten the wrong line, in the one file whose drift has already shipped. Every rule in the script is anchored on the key instead, it refuses to write a file that does not already hold the current version, and `--dry-run` prints the list first. The four version guards are unchanged and are now the script's negative control: run it, run the gate, and a missed site is named by a test rather than found by a user.

### A package npm has never seen is the one step that cannot be retried

`pnpm -r publish` walks the workspace in dependency order and skips versions already on npm, so a partial run is safe to re-trigger — with one exception, and it is unforgiving.

**A package being published for the FIRST time can be refused**, by a name that is taken, a name npm judges too similar to an existing one, or an org policy. Everything that depends on it has already been rewritten to an EXACT version by the time it is packed (`"open-verification": "3.1.0"`, not `workspace:*`), and npm publishes are immutable. So a refusal in the middle of the run leaves the packages that went out BEFORE it permanently uninstallable, and the fix is a new patch version of every one of them.

`open-verification` was exactly this at 3.1.0: an unscoped name npm had never seen, hard-depended on by `core`, `server` and `engine`.

So, before cutting a release that adds a package:

```bash
npm view <name>                                 # 404 = nobody owns it. Anything else, STOP.
cd <package> && npm publish --access public     # publish it ALONE, first
npm view <name> version                         # it is really there
```

Then cut the release as normal; `pnpm -r publish` finds that version present and skips it. Ordering inside the run is handled for you — the risk is not the order, it is that the first publish of a new name is the only step in the release with no way back.

### What the gates already prove about the docs, and what they do not

`pnpm test:unit` carries the shipped-guidance guards, so a release cannot go out with docs that contradict the code. They cover **README.md, SKILL.md, every page under `docs/`, every published skill, and every package README**:

| Guard | What it would catch |
| --- | --- |
| every declared tool name is callable | a renamed `reticle_*` tool leaving dead prose |
| documented commands are run through the real CLI parser | a retired subcommand, or a flag that no longer exists |
| nobody is told to `npx` a package we do not own | `npx reticle`, which fetches somebody else's package |
| no runnable shell block assumes the `reticle` bin | a command that fails for a reader who installed nothing |
| every published skill has valid frontmatter and a matching name | a skill the registry silently refuses to install |
| the plugin version matches the release | a `/plugin` UI pinning everybody to a stale version |
| docs index and navigation cover every page | a page nobody can reach |

Two limits worth knowing before trusting a green run.

**Flag validation is per-command.** `init` and `serve` reject an unknown flag; `doctor`, `status`, `gate` and `open` accept one silently, so a documented flag that quietly stopped existing on those commands still passes. Making the parser uniform would close it, and would be a behaviour change to argument handling rather than a docs fix.

**None of it checks the deployed site.** The guards read this repository. `docs.reticle.sh` is a separate Mintlify deployment, and it has served pages several commits behind before, so a page being correct here is not evidence that it is correct in front of a user. Check the live page after a release, not only the source.

4. `pnpm changelog:assemble` — splices every `.changes/*.md` entry into `[Unreleased]` and deletes the consumed files (`--dry-run` prints the result and touches nothing). Then move `[Unreleased]` under a `## [3.2.0] — YYYY-MM-DD` heading; leave a fresh empty `[Unreleased]`.

   **First, check what landed behind it:**

   ```bash
   git log --oneline "$(git log -1 --format=%H -- CHANGELOG.md .changes)"..HEAD
   ```

   A release section is written once and then commits keep arriving, so the entry you are about to publish describes the release as it was on the day somebody opened the section. That has now happened twice in one release: the first time thirty-three commits had landed behind it including both headline fixes, the second time eighteen more. Both were found by running exactly the command above, and nothing else would have found either.

   Not every commit earns an entry — a retuned test budget or a new internal guard changes nothing a user can observe. The question to ask of each is whether somebody deciding whether to upgrade would want to know.

5. `git commit -m "chore(release): v3.2.0"` → PR → merge.
6. `git tag v3.2.0 && git push --tags`
7. **Publish a GitHub Release** on that tag, body = the changelog section. This is what triggers publishing — [`.github/workflows/publish.yml`](.github/workflows/publish.yml) runs the gates again and `pnpm -r publish`es in dependency order with npm provenance. It skips versions already on npm, so a partial run is safe to re-trigger.

   **Publish through the workflow, not from a laptop.** The workflow supplies `RETICLE_ISSUER_PUBLIC_KEY`, which `server`'s `prepack` stamps into the built artifact; without it the tarball ships in eval mode, where every enterprise licence key activates nothing and neither runtime nor any gate reports it. A local `pnpm -r publish` now REFUSES rather than producing that artifact quietly — `RETICLE_ALLOW_EVAL_PUBLISH=1` is the deliberate override. `--dry-run` is unaffected and stays the authority it is described as above.

8. `npm view @reticlehq/server version` to confirm, then post the release in Discord `#announcements` with the one-line "why you'd care".
9. **Record the new bench baseline.** The bench gate compares every PR with the last row of `bench/history.jsonl`. During the release cycle that row stays the previous release, so each PR is measured against the last shipped version. After the release ships, record the most efficient main CI run of the cycle as the next row:

   ```bash
   git switch --detach <sha of that run>
   gh run download <run id> -n bench-raw -D bench/raw     # CI's numbers; a local run scores differently
   node bench/harness/record.mjs "<version>" "<run id and why this run>"
   ```

   Carry only the new `bench/history.jsonl` row to a branch from main, and open a PR. `record.mjs` refuses an `analysis.json` from another commit. No row was recorded for 4.0 to 4.3, so until 4.4.0 the gate compared every PR with 3.9.0, and PRs passed or failed on noise.

If a release goes out broken: publish a patch. Never `npm unpublish` — installs in the wild break.

## Pre-releases

Risky or contract-touching work ships as `2.3.0-rc.1` on the `next` dist-tag first, announced in Discord for anyone willing to try it. Same process, `--tag next` on the publish.
