# Docs index

Two audiences share this directory: people using Reticle and people working on it. Every page carries a `description` in its frontmatter saying what it answers; this index is the shortcut when you want to scan all of them at once.

Everything here is published to [docs.reticle.sh](https://docs.reticle.sh) by `docs.json`, which is the Mintlify config for this directory. Five tabs. **Guides** to learn in order, grouped by what you are doing (get started, install, instrument, verify and ship, work with agents, and when it goes wrong). **Reference** to look one thing up. **Desktop** because Electron and Tauri are a different shape of problem and deserve their own front door, **Resources** to decide or to check a claim, and **Contributing** for people working on Reticle. Contributor docs sit in a tab rather than hidden, since they were reachable by URL anyway, and an unlisted page is a page nobody finds.

---

## For people using Reticle

**Start:** [quickstart.mdx](quickstart.mdx) → [usage.md](usage.md) (the full tool reference).

| Page | What it answers |
| --- | --- |
| [quickstart.mdx](quickstart.mdx) | five minutes to a real verdict; every response on it was captured live |
| [what-is-reticle.mdx](what-is-reticle.mdx) | the definition, where it fits beside other tools, and what it needs to run |
| [why-reticle.mdx](why-reticle.mdx) | the false-green problem, the measured case, and what pairs well with it |
| [use-cases.mdx](use-cases.mdx) | what people verify with it: agent-built changes, security behaviour, accessibility, performance, SEO basics, personas |
| [install-agentic.mdx](install-agentic.mdx) | what `npx @reticlehq/server init` writes, and how to read its marks |
| [install-manual.mdx](install-manual.mdx) | wiring the MCP server and SDK by hand, per agent and framework |
| [skill-setup.md](skill-setup.md) | the setup half of SKILL.md: what to pass `init`, reading its report, and what to do when it cannot finish |
| [getting-started.md](getting-started.md) | install it, connect an agent, verify something |
| [usage.md](usage.md) | the long-form narrative; most of it now has a focused page, and it says so at the top |
| [predicates.mdx](predicates.mdx) | the predicate grammar, and which kinds actually prove something |
| [capabilities.mdx](capabilities.mdx) | coverage, storage, fake clocks, crawl, visual diff, network mocking |
| [recipes.mdx](recipes.mdx) | worked examples for real situations, with the response each returned |
| [actions.mdx](actions.mdx) | every action and its arguments, including `press` and its history |
| [environment.mdx](environment.mdx) | every environment variable Reticle reads, what it changes, and which process reads it |
| [faq.mdx](faq.mdx) | production, frameworks, comparisons, and the honest limits |
| [tools/overview.mdx](tools/overview.mdx) | the ten advertised tools, the rest reachable on demand, and why |
| [tools/snapshot.mdx](tools/snapshot.mdx) | `reticle_look { action: "page" }`: three modes, from full tree to a 25-token route check |
| [tools/query.mdx](tools/query.mdx) | `reticle_look { action: "find" }` finds elements by their reported roles, names and labels |
| [tools/inspect.mdx](tools/inspect.mdx) | `reticle_look { action: "element" }`: one element, down to source and design tokens |
| [tools/navigate.mdx](tools/navigate.mdx) | `reticle_navigate`, and why `ok` does not mean the page arrived |
| [tools/act.mdx](tools/act.mdx) | `reticle_act` acts, proves nothing, and says so |
| [tools/act-and-wait.mdx](tools/act-and-wait.mdx) | `reticle_act_and_wait`, the tool that produces a verdict |
| [tools/act-sequence.mdx](tools/act-sequence.mdx) | `reticle_act { steps: [...] }`: batch a form into one round trip |
| [tools/observe.mdx](tools/observe.mdx) | `reticle_observe`, the whole timeline when you don't know what broke |
| [tools/network.mdx](tools/network.mdx) | `reticle_observe { action: "network" }`: the request log, redaction, and buffer honesty |
| [tools/console.mdx](tools/console.mdx) | `reticle_observe { action: "console" }`, and an empty result that proves it looked |
| [tools/state.mdx](tools/state.mdx) | `reticle_look { action: "state" }`: what the app believes, not what it drew |
| [tools/wait-for.mdx](tools/wait-for.mdx) | `reticle_assert { action: "wait" }`, for consequences you did not cause |
| [tools/assert.mdx](tools/assert.mdx) | `reticle_assert`: verdicts, and a real failure explained |
| [tools/sessions.mdx](tools/sessions.mdx) | `reticle_session { action: "list" }`: the health fields that decide if driving works |
| [tools/tools-and-run.mdx](tools/tools-and-run.mdx) | `reticle_tools` / `reticle_run`, reaching the tools that are not advertised |
| [tools/session-and-feedback.mdx](tools/session-and-feedback.mdx) | `reticle_session` / `reticle_session { action: "feedback" }`, the human boundary |
| [tools/realms.mdx](tools/realms.mdx) | `reticle_open_realm`, `reticle_close_realm` and `reticle_attach_tab`: open a desktop app or a tab of your browser as a session |
| [packages.mdx](packages.mdx) | every library at a glance: what it does, why it exists, when you need it |
| [packages/](packages/) | one page per published package, with its real exported API and dependencies |
| [autodrive.md](autodrive.md) | letting Reticle drive the app itself, and keeping the flows it records |
| [best-practices.mdx](best-practices.mdx) | the habits that make a verdict worth trusting |
| [skill-file.mdx](skill-file.mdx) | the paste-one-URL skill that teaches an agent Reticle |
| [agent-cheatsheet.md](agent-cheatsheet.md) | the condensed version an agent keeps in context |
| [reticle-manual.md](reticle-manual.md) | GENERATED: what each tool actually returned when it was called, per argument shape |
| [for-agents.md](for-agents.md) | how to fetch these docs as Markdown or `llms.txt` |
| [architecture.md](architecture.md) | how it works, and why it is built this way |
| [protocol.mdx](protocol.mdx) | the Open Verification Protocol: the rules Reticle decides by, published separately so you can check them |
| [platform-integration.md](platform-integration.md) | Vite, Next, Remix, Astro, plain HTML |
| [http-transport.md](http-transport.md) | driving the tools over plain HTTP/SSE, for clients that cannot reload MCP |
| [desktop.mdx](desktop.mdx) | Electron and Tauri in full: setup, IPC, screenshots, headless, troubleshooting |
| [computer.mdx](computer.mdx) | the computer realm: any desktop app on macOS, Windows or Linux, with no SDK |
| [frameworks.mdx](frameworks.mdx) | what is supported, what is wired-but-unverified, and the wiring |
| [state-management.mdx](state-management.mdx) | zustand, Redux, and eight adapters |
| [instrumentation.mdx](instrumentation.mdx) | stores, signals, testids, and how verdicts get stronger |
| [troubleshooting.mdx](troubleshooting.mdx) | nothing connected, click did nothing, verdict says unknown |
| [cli.mdx](cli.mdx) | the CLI at a glance, with real output and measured exit codes |
| [cli/](cli/) | one page per command: every flag, what it prints, and its exit codes |
| [integration-patterns.md](integration-patterns.md) | wiring it into a real codebase |
| [flows.md](flows.md) | record → save → replay → heal |
| [testing.md](testing.md) | `@reticlehq/test`, turning a session into a CI suite |
| [multi-agent-testing.md](multi-agent-testing.md) | more than one agent on one app |
| [human-control.md](human-control.md) | taking the wheel back from the agent |
| [deploy-checks.md](deploy-checks.md) | running Reticle against a deployed build |
| [production-mode.md](production-mode.md) | driving a live site under a policy that refuses payments, deletions and invites |
| [token-efficiency.md](token-efficiency.md) | why it costs less than a screenshot loop |
| [benchmarks.md](benchmarks.md) | how the numbers were measured, including where Reticle loses |
| [vs-playwright-mcp.mdx](vs-playwright-mcp.mdx) | outside-in vs inside-out, and when Playwright is right |
| [vs-chrome-devtools-mcp.mdx](vs-chrome-devtools-mcp.mdx) | cheaper per look, catches less: the trade, measured |
| [vs-screenshots.mdx](vs-screenshots.mdx) | why a better vision model does not fix a non-visual bug |
| [prompt-capture.md](prompt-capture.md) | the prompt hook `init` installs: what it keeps, what leaves, and every switch to turn it off |
| [what-is-recorded.md](what-is-recorded.md) | what Reticle keeps, what is redacted, and what it takes for any of it to leave your machine |
| [telemetry.md](telemetry.md) | what is collected, and how to turn it off |
| [local-registry.md](local-registry.md) | installing an unpublished build |
| [license-activation.mdx](license-activation.mdx) | you have a key: where to set it, how to confirm it, what to do when it fails |
| [enterprise.md](enterprise.md) | the licensed surface |

## For people working on Reticle

**Start:** [`CONTRIBUTING.md`](../CONTRIBUTING.md) → [gates.md](gates.md).

| Page | What it answers |
| --- | --- |
| [gates.md](gates.md) | **I changed some files. Which gate do I run?** |
| [gate-plan.md](gate-plan.md) | why the gates are shaped this way, and what is still unbuilt |
| [required-checks.md](required-checks.md) | which checks actually block a merge, and which only look like they do |
| [adapters.md](adapters.md) | what an adapter is, the three kinds, and how to write one |
| [state-files.md](state-files.md) | what to do when a file on disk came from a different version of Reticle |
| [system-map.md](system-map.md) | how a tool call reaches the app, and which failures are silent |
| [contributing/telemetry/contract.md](../contributing/telemetry/contract.md) | required reading before touching anything that emits |
| [contributing/telemetry/events.md](../contributing/telemetry/events.md) | every event kind and its payload, when it is sent, why, and an example |
| [first-drive.md](first-drive.md) | clone to a real verdict in about fifteen minutes, and the traps on the way |
| [debugging.md](debugging.md) | debugging Reticle itself: the four signals and what each answers |
| [fixtures.md](fixtures.md) | the sibling `reticle-fixtures` repo: install complexity, not regressions |
| [matrix/README.md](matrix/README.md) | submitting an MCP-client compatibility record, the best first contribution |
| [matrix/MATRIX.md](matrix/MATRIX.md) | which clients are known to work (generated; do not hand-edit) |
| [`../apps/README.md`](../apps/README.md) | what belongs in `apps/`, and what does not |
| [`../apps/e2e/harness-rules.md`](../apps/e2e/harness-rules.md) | the four rules every gate obeys, and the incident behind each |
| [`../bench/README.md`](../bench/README.md) | what in `bench/` is live and what is a kept one-off study |

`fixtures-dispatch-receiver.yml` is not a doc; it is the workflow template `reticle-fixtures` needs, kept in this repo so the two ends of the contract cannot drift apart.

---

**Adding a page?** Three things, all required. Give it `title` + `description` frontmatter and no `# H1`. Mintlify renders the frontmatter title as the heading, so an H1 shows up twice. Add its slug to the right tab in `docs.json`. Add a row to the right table above. A page missing from `docs.json` is one nobody can reach; a page missing from this index is one no contributor knows exists.

**Adding a second product?** Do not nest these files under a product folder pre-emptively; that renames every live URL to buy nothing. Mintlify supports `navigation.products`, where each product declares its own `directory`. When the second product exists, put its pages in `docs/<product>/`, switch `docs.json` from `tabs` to `products`, and give this product `"directory": ""` so today's URLs keep working.
