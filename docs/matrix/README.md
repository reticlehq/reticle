# Submitting a client-matrix record

[`MATRIX.md`](./MATRIX.md) shows which MCP clients Reticle works in, and on whose machine each check ran. Most rows are **◐**: `init` or `setup` writes a runnable config where that client documents it, and **nobody has run that client**. Turning a ◐ into a ✅ takes about three minutes and is the highest-value contribution you can make.

You do not tell us it works. You **run the check, run your client, and submit the output**, the same shape as [CNCF's Kubernetes conformance](https://github.com/cncf/k8s-conformance). A claim nobody can trace back to a machine and a commit cannot gate anything.

## 1. The machine half (no client needed)

```bash
pnpm build
node apps/e2e/client-compat.mjs --only <client> --emit-dir docs/matrix/<version>
```

That verifies `init` or `setup` writes a config where your client documents it, that it parses under **that client's own key**, and that the command inside it starts and advertises tools. It also writes a ready-to-edit `<client>-machine.json` record. It does **not** check that your client reads the file, which is why step 2 exists.

## 2. The human half (this is the part that matters)

1. Run `npx @reticlehq/server init` in a real project (or `reticle setup mcp` for user-scope agent registration).
2. **Restart your client.** Every client reads MCP config at startup; skipping this step is the most common reason tools do not appear.
3. Ask your client to list Reticle's tools. Note **how many** it lists.
4. Stop the daemon cleanly on every OS (never killing the `reticle mcp` proxy) and call a Reticle tool again:

```bash
npx @reticlehq/server stop
```

Does the client recover on its own, or does it need a manual reconnect? 5. If anything failed, copy your client's error text **verbatim**. That sentence is worth more than the rest of the record; it is the only thing that says what your client thinks went wrong.

## 3. Submit it

Rename or write `docs/matrix/<reticle-version>/<client>-<yourhandle>.json`:

```json
{
  "reticle": { "version": "3.11.1", "commit": "abc1234" },
  "client": { "id": "windsurf", "version": "1.2.3" },
  "host": { "os": "win32 10.0.26200", "node": "v22.15.0" },
  "checks": {
    "registered": true,
    "toolsVisible": 10,
    "survivedDaemonRestart": true,
    "clientError": ""
  },
  "verdict": "works",
  "by": "your-github-handle"
}
```

Validate it, regenerate the table, and open a PR:

```bash
node apps/e2e/matrix.mjs --validate docs/matrix/<version>/<file>.json
node apps/e2e/matrix.mjs
```

CI runs the same validator on every PR, so a malformed record fails before a human reads it.

## What the validator insists on, and why

- **`works` requires `checks.toolsVisible > 0`.** "It works" with no number is the self-report this flow exists to replace.
- **`broken` requires `checks.clientError`**, your client's own words, verbatim. A failure nobody can act on is worse than no record.
- **Every record needs a host and a version.** A cell nobody can place is decoration.

**A `broken` record is as welcome as a `works` one and passes the same checks.** It is usually more useful: it shows when a client changed its config path or stopped reading our entry shape. If your client does not work, that is the record we most want.
