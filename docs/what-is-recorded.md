---
title: What is recorded
description: What Reticle keeps on your machine, what is redacted, and what it takes for any of it to leave.
---

Reticle drives your app and reads what it did. That means it holds real content from real pages, so this page says exactly what it keeps, where it keeps it, and what it takes to make any of it leave.

If you read one line: **a verdict is entirely local and needs no account.** Nothing from your app leaves the machine until you link a project (`reticle connect`, or `RETICLE_API_KEY` in CI). After that, what syncs is set by `reticle config`, and when the Harness drives, the platform sees the steps it drives. A linked project also sends each prompt you typed, and the message the agent closed its turn with, with the runs that verify it, unless `"shareRequests": false`; see [Prompt capture](prompt-capture.md). Secret values never leave. (Usage counts, which carry nothing from your app, are separate and described in [Telemetry](telemetry.md).)

## On your machine

In a wired project, everything lands in `.reticle/` in your project, and it is yours. Reticle writes nothing into a project that you did not wire. A run that matches no project goes to `~/.reticle/unmatched/`. Four kinds of thing:

|  | what it is | what is in it |
| --- | --- | --- |
| **runs** | a verdict and its evidence | what was claimed, whether it held, the request or state change that decided it, and the `file:line` of the element driven |
| **flows** | a journey you drove, saved so it can be replayed | the steps, the anchors they resolve by, and the values that were typed |
| **memory** | what this project has learned across sessions | intents you declared, envelopes of normal behaviour, notes about anchors that drift, the coverage ledger (`coverage.json`), the notes people pinned in the HUD (`notes.json`), the newest prompt (`request.json`) and every prompt (`requests.jsonl`, rotated to `requests.1.jsonl`) that the prompt hook captured or the agent relayed, redacted |
| **episodes** | every tool call behind the work, in `episodes/` | each call to Reticle's tools with its arguments (typed values removed), its whole result and the page events it caused; and, from the agent hooks, the agent's own shell commands, edits and web calls, its model and its closing messages, redacted ([Prompt capture](prompt-capture.md)) |

`.reticle/` splits into a part meant for git and a part meant to stay local. Flows are the part worth committing: a saved flow is a regression test. Evidence, the episodes with it, is the part that is not.

## What is redacted, and what is not

**Credential-shaped fields are redacted when a flow is saved.** A value typed into a field whose name looks like a secret is replaced with `<redacted: supply at replay>`, and replay reads the real value from `RETICLE_SECRET_<FIELD>` at run time. It keys off the field's name across every anchor kind (a testid, an accessible name, a signal), so an app without test ids is covered too.

New compiled recordings that fill the same secret field more than once give each fill its own variable: `RETICLE_SECRET_PASSWORD`, `RETICLE_SECRET_PASSWORD_2`, and so on. The variable name is stored in the fill's `secret` argument; the `value` stays `<redacted: supply at replay>`. Sequence children share this ordering, and suffixes skip other fields' keys. Supply those names in a replay call's `secrets` map or in the daemon environment; per-call values take precedence. Existing saved flows keep their original unsuffixed supply when loaded, including repeated legacy placeholders, without rewriting the file. Re-saving an already anchored flow, including an in-page recording, preserves its supplied secret names.

**It is name-based, and that is the limit worth knowing.** It redacts a password. It does not redact a customer's name typed into a search box, because nothing about that field says "secret". A flow records the journey you actually drove.

So: **drive staging.** Not because the risk is large, but because it is real and avoiding it is free.

Network bodies are **not** captured by default, with one exception: the response body of a failed request (HTTP 400 and up, at most 4 KB) is kept, because it says why the request failed. `captureErrorBodies: false` turns that off too. When you turn body capture on (`captureNetworkBodies: true`, or `VITE_RETICLE_CAPTURE_BODIES=1`), redaction runs **before each body is kept**. Built-in rules mask keys such as `password`, `apiKey` and `authorization`, selected token keys, and high-confidence secret shapes such as JWTs and `sk_live_…` keys. Other credential values can remain under names or in formats those rules do not recognize; add app-specific field names with `redact.keys` and use staging. Page content that reaches a verdict is the element text and attributes the assertion needed, not a copy of the DOM.

## The computer realm

The [computer realm](computer.mdx) reads one desktop application from outside. It reads only the application it joined, and the folders that you name with `--watch`:

- **The accessibility tree** of that application: the role, name, value and place of each element on the screen. The application's own words are in it, so the tree can hold real content.
- **The settings** of that application (macOS). A setting that an action changed is reported with its key and its old and new values. An application in a sandbox keeps its settings where the realm cannot read them.
- **The bytes that the application wrote to disk.** The operating system keeps the count. The realm reads the count, not the files.
- **That the clipboard changed.** The realm never reads what is on the clipboard.
- **A picture of the window**, only when an agent calls `reticle_screenshot`. On macOS the words in the picture are read on the machine with Apple Vision. Nothing leaves the machine for that.
- Of another application, only the name and role of an element that covers the target.

Files under `~/.reticle`:

| File | Who writes it | What it holds |
| --- | --- | --- |
| `computer.json` | you | Your limits: `backgroundOnly` and `hud`. Reticle only reads it. |
| `computer-open.json` | you, Reticle when you answer **Always**, or an agent after you say yes | The applications that an agent may open with `reticle_open_realm`. |
| `computer-ask-again.json` | `reticle-computer`, after **Stop** in the HUD | The applications you stopped. The next open of one asks you again, and your answer removes it. |
| `computer.stopped` | `reticle-computer` 4.0.0, after **Stop** in the HUD | The time of the stop. Later versions write no such file, and remove an old one at the next join. |

What the realm reads goes into runs and episodes like any other session, under the same rules as above.

## What leaves, only if you ask

`reticle connect` signs this machine in and binds one repo to one cloud project. Until that has happened, or `RETICLE_API_KEY` is set in the environment, `reticle sync` has nothing to talk to and the sync path is a no-op. The code calls this the no-phone-home default. A key in the environment is how CI syncs with no login and no link, and it goes to the hosted service unless `RETICLE_CLOUD_URL` names another host.

Once linked, you choose what syncs:

```bash
npx @reticlehq/server config --runs on|off --flows on|off --memory on|off
```

`--memory` covers the coverage ledger and the HUD notes as well, and the notes are the words people typed. **Prompts are shared by default from a linked project.** `reticle init` installs a hook that keeps each prompt you send, redacted, in `.reticle/` ([Prompt capture](prompt-capture.md)). A run written soon after a prompt carries it to the platform, so the dashboard can show what each run was for, and the Harness sends the newest one to the platform planner as a goal. A key in the environment (`RETICLE_API_KEY`) counts as linked. `"shareRequests": false` in `.reticle.json` keeps every request on the machine. An unlinked project sends it nowhere. The prompt files are in `.reticle/.gitignore` either way.

A run also carries the agent's model and, under the same `shareRequests` rule as the prompt, the message the agent closed its turn with. Nothing else from `episodes/` leaves: the files stay on the machine. `"promptCapture": false` in `.reticle.json`, or `RETICLE_PROMPT_CAPTURE=0`, stops all that the agent hooks keep: the prompts, the tool calls, the model and the closing messages. `RETICLE_JOURNAL=0`, or `"journal": false` in `.reticle.json`, stops the episode log.

The Harness runs on the platform, so the platform sees what it drives: each step's result goes there so it can choose the next one. A secret field is sent by name only; its value is typed in on your machine.

**Your apps, for the platform.** While a project is linked, the daemon tells the platform every ten seconds, with or without an app open, which apps on this machine have Reticle connected, so the dashboard can show which apps are live. For each app it sends: a key made from a hash of this machine and the project's folder (the folder path itself never leaves), the project's name (its package name, else its folder's name), the address the app is open at with Reticle's own query parameters removed, the page title, what it is built with (`react`, `vite`, `electron`, …), this machine's name, the Reticle version, and what this daemon can do for the platform. The platform keeps the last report for each app until the project is deleted. Its answer can ask this machine to open one of those apps again, or show you a short notice (for example, to update Reticle), which appears in the daemon's log and on the HUD.

**Drives asked for from the platform (older platforms).** To test an app on your machine, press Run Harness in its HUD or ask your coding agent; the dashboard chat no longer starts drives here. An older platform can still ask: when someone in your workspace asked its chat to drive one of your apps, the daemon drives it here, on your machine: in the tab you have open, or in a browser of its own, headless or in a window, as the chat asked. It only opens addresses on this machine or apps already open here. On a recent platform, the platform decides each step: it sends Reticle tool calls from a fixed list (reading the page, acting on it, asserting, recording and replaying flows), the daemon runs them in that one tab, and sends back what each returned, which includes what the page showed. On an older platform, the daemon drives and sends back each step's result and how the drive ended. Either way the platform keeps the drive as a check you can open in Runs. Unless the request said not to record, the daemon also sends a picture of the tab it is driving, a JPEG about once a second, so the chat can show the drive live and replay it afterwards. Pictures are kept with that check (at most a few minutes' worth per drive) and deleted with the project. A tab the daemon opened, headless or in a window, can be pictured, with Reticle's own panel left out; so can the window `reticle drive` opened, which is pictured as you see it, panel included. A tab in your own browser sends steps only. Unlinking the project stops all of it.

## Telemetry, which is separate from all of the above

The CLI sends usage events: event names, a random installation id, and a hash of the project's git origin. A linked project adds its workspace id, and a licensed build adds its licence id, so those events can be connected to an organization. No code, no page content, no URLs from your app. No IP address and no location: each event tells the analytics service not to store the address or look up a location from it. It is how we know which parts of the product are reached at all.

```bash
RETICLE_TELEMETRY=0          # this shell
DO_NOT_TRACK=1               # the convention, honoured
npx @reticlehq/server telemetry disable   # this machine, permanently
```

Telemetry carries no free text. Free text leaves in three ways: a feedback report (never collected passively; `RETICLE_FEEDBACK=0` disables it; a reply address is sent only when you give it with `--contact`), HUD notes on a linked project with `--memory on`, and your prompts and the agent's closing messages from a linked project. Prompts and closing messages are on by default once a project is linked; `"shareRequests": false` stops them.

The daemon also fetches a small public file, `https://reticle.sh/hud/notices.v1.json`, for the notices in the HUD's rail. The request carries nothing about you or your project. `RETICLE_TELEMETRY=0` or `DO_NOT_TRACK=1` stops it, and `RETICLE_HUD_NOTICES_URL` points it elsewhere.

The one-line installer fetches one public file too, `https://reticle.sh/install/agent-prompt.v1.json`: the prompt it prints for you to paste into your coding agent. It is a plain GET with a three-second timeout that sends nothing about you, your machine or your project. The installer checks the file (a JSON object whose `prompt` is text of at most 4000 characters), removes every control character but the newline, and only prints it; nothing in it is ever run. If the fetch is off, fails or the file does not pass, it prints the copy it carries instead. The same `RETICLE_TELEMETRY=0` or `DO_NOT_TRACK=1` stops the fetch, and `RETICLE_AGENT_PROMPT_URL` points it elsewhere.

## What `init` writes to your project

Run it with `--dry-run` and it prints the whole plan without writing anything:

```bash
npx @reticlehq/server init --dry-run
```

`--app <dir>` picks which app in a monorepo. `--no-mcp` skips registering the MCP server with your agents and skips the agent rule files with it. `--files-only` writes the files and stops, without booting your dev server.
