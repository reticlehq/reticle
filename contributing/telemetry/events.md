# Telemetry events

> **For contributors, not users.** This page documents the event schema, so that a person who changes Reticle sends the right shape. It contains no field data. Every id, number and value in the examples is fake.
>
> To learn what Reticle collects and how to turn it off, read the user page, [`docs/telemetry.md`](../../docs/telemetry.md). Read the rules in [`contract.md`](contract.md) before you change anything that sends an event.

`TelemetryEventKind` in `core/src/telemetry.ts` is the closed list of kinds. When this page and that file disagree, the file is correct and this page has a bug. Two guards hold the names: `server/src/guards/docs/telemetry-events-are-documented.test.ts` fails when a kind is missing from this page or from the user page, and `server/src/telemetry/telemetry-contract.test.ts` fails when a kind is missing from the contract.

| File | Defines |
| --- | --- |
| `core/src/telemetry.ts` | `TelemetryEventKind`, the envelope, and most payload blocks |
| `core/src/telemetry-session.ts` | `SessionSummarySchema`, `ProjectProfileSchema`, `MachineSnapshotSchema` |
| `core/src/telemetry-feedback.ts` | `FeedbackSchema`, `IdentitySchema` |
| `core/src/telemetry-signals.ts` | the `hud`, `link`, `harness`, `gate`, `proxyExit`, `daemonDeath` and `wakeRefusal` blocks, the `spawnMethod` scalar, and the account and client fields |
| `core/src/telemetry-bug.ts` | `BugFoundSchema` |
| `server/src/telemetry/telemetry.ts` | `emit()`, which builds every event and flattens its block |

## How to read this page

- Each event has the same parts: **When**, **Why**, **Unit**, **Fields** and **Example**. Some have a **Trap**.
- **Unit** says what one row counts. Read it before you count rows.
- The example is the `properties` object of the PostHog `capture` call. `emit()` flattens each block under its own prefix: `verification.verified` arrives as `verification_verified`. The `versionChange` block arrives under the prefix `version_`.
- The examples show the fields of the event and a few envelope fields. Every event also carries the full envelope below.

## The envelope

`TelemetryEventSchema` wraps every event. These fields can be on any kind.

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `v` | literal `3` | always | `TELEMETRY_EVENT_VERSION`. It changes when the shape changes, so you can segment old senders. |
| `anonymousId` | string | always | A random UUID in `~/.reticle/telemetry-id`. It is the PostHog `distinct_id`: one machine, not one person. |
| `projectId` | string | always | A one-way hash of the normalised git origin, else the git root, else the package root, else the working directory. |
| `projectIdSource` | `ProjectIdSource` | always | `git_origin`, `git_root`, `package_root` or `cwd`. Only `git_origin` rows compare across machines. |
| `sessionId` | string | session-scoped kinds | One daemon run. See [Session scope](#session-scope). |
| `ts` | int | always | The client clock, epoch ms. |
| `version` | string | always | The Reticle version that sends the event. |
| `ci` | boolean | always | The `CI` variable is set. |
| `os` | string | always | `process.platform`. |
| `tzOffsetMin` | int | always | Minutes from UTC. No location. |
| `actor` | `TelemetryActor` | some kinds | `human` or `agent`. |
| `automation` | `AutomationHint` | when set | `agent_sandbox`, `ci_runner`, `container` or `hosted_workspace`. A hint, never a filter. |
| `installSource` | `InstallSource` | always | The declared install route: `skill_file`, `npx_skill`, `plugin`, `install_script`, `docs_site`, `readme`, `blog`, `cli_direct` or `unknown`. Read once per process: `.reticle.json` first, then `RETICLE_INSTALL_SOURCE`, then `~/.reticle/install-source`. |
| `internal` | `true` | team machines only | `RETICLE_INTERNAL` is `1`, `true`, `yes` or `on` (any case), or `~/.reticle/telemetry-internal` exists. Remove these rows from every user count. The e2e batteries and the bench MCP client set it. |
| `idEphemeral` | `true` | when the id file cannot be written | `anonymousId` is new in each process. Do not count these rows as people. |
| `accountState` | `TelemetryAccountState` | always | `signed_out`, `signed_in` or `linked`. |
| `linked` | boolean | always | The project reports to a workspace. |
| `workspaceId` | string | linked projects | The workspace's platform id. Never its name, never an email. |
| `client` | `AgentClient` | when known | Which coding agent, normalised. `other` for a name not on the list. |
| `launch` | `LaunchMethod` | always | `npx`, `global`, `project` or `other`. |
| `licenseId` | string | licensed builds, active key | An opaque licence id. |
| `licenseStatus` | `LicenseActivation` | licensed builds | `active`, `missing`, `invalid` or `expired`. |
| `licenseKeyPresent` | boolean | when set | A licence key is in the environment. Never the key. |
| `$process_person_profile` | `false` | always | PostHog makes no person profile. |
| `$geoip_disable`, `$ip` | `true`, `"0.0.0.0"` | always | They keep the request address and a location off the row. |
| `$session_id` | string | session-scoped kinds | A copy of `sessionId`, for the PostHog session views. |
| `$groups` | object | licensed builds | `{ "organization": <licenseId> }`. |

Each event then carries at most one payload block: `feedback`, `command` and `flags`, `session`, `project`, `verification`, `versionChange`, `crash`, `identity`, `connection`, `init`, `onboarding`, `bug`, `refusal`, `outage`, `instrumentation`, `hud`, `link`, `harness`, `proxyExit`, `daemonDeath`, `wakeRefusal` or `gate`.

> `emit()` builds its event from a list of keys that it names. A block that is not on that list is dropped with no error. The contract says which lists to change when you add a block.

### Properties that PostHog adds

PostHog adds some properties at ingestion. Reticle does not send them. Do not read them as Reticle fields.

| Property                     | Note                                                   |
| ---------------------------- | ------------------------------------------------------ |
| `$geoip_*`                   | Older rows only. Current senders set `$geoip_disable`. |
| `$transformations_succeeded` | Pipeline bookkeeping. Ignore it.                       |

## Session scope

`isSessionScoped()` in `core/src/telemetry.ts` decides if an event carries `sessionId`. Fourteen kinds are session-scoped:

`daemon_started`, `daemon_stopped`, `session_progress`, `mcp_client_connected`, `app_instrumented`, `project_profiled`, `verification_completed`, `bug_found`, `tool_refused`, `runtime_crashed`, `feedback_submitted`, `hud_viewed`, `hud_signin_prompted`, `harness_run`, `desktop_opened`, `desktop_task_ended`, `desktop_access_changed`, `desktop_tour_step`, `desktop_signin_changed`.

The other kinds are one-shot or come from the MCP proxy process. A per-process id on `reticle status` joins to nothing, so it is not sent.

`mcp_connection_lost` and `mcp_proxy_exited` come from the proxy, not the daemon, so they carry no `sessionId`. They carry `proxyId` instead. To join an outage to a daemon run, find the `mcp_client_connected` row with the same `connection_proxyId`: that row carries the daemon's `sessionId`.

## Join keys

| Key | Joins | Note |
| --- | --- | --- |
| `anonymousId` | every event of one machine | Not a person. Ephemeral ids (`idEphemeral`) count processes. |
| `projectId` | every event of one project | Comparable across machines only when `projectIdSource` is `git_origin`. |
| `sessionId` | the events of one daemon run | Session-scoped kinds only. |
| `proxyId` | `mcp_connection_lost`, `mcp_proxy_exited` and `mcp_client_connected` of one proxy process | `mcp_client_connected` also carries the daemon's `sessionId`. |
| `workspaceId` | OSS events and the platform's own analytics | Linked projects only. |

## Legacy kinds that still arrive

Old installs still send these names. No current code sends them. Remove them from v3 charts, or segment on `v`.

| Kind | Schema | Meaning in that version |
| --- | --- | --- |
| `invoke` | v1 | The CLI binary ran. Not a tool call. |
| `tool` | v1 | One tool call. The session summary replaced it. |
| `session_start`, `session_end` | v1 | Process start and end. |
| `install` | v1 | First run. `reticle_installed` replaced it. |
| `key_validation_probe` | v1 | A licence probe. |
| `instrumentation_stalled` | v3 | Removed. Use `daemon_started` minus `app_instrumented`, joined on `sessionId`. |
| `identified` | v3 | Removed with `reticle identify`. It is still in `TelemetryEventKind`; see below. |

---

## reticle_installed

**When:** the first real command on a machine. A probe (`--version`, `--help`, `telemetry`) on a new machine does not send it. The probe leaves `~/.reticle/install-pending`, and the next real command sends the event. Sent from `reportCliRun` in `server/src/telemetry/cli-telemetry.ts`. **Why:** the install count, and the route that brought the install in. **Unit:** one machine, once. A machine whose id file cannot be written sends none. **Fields:** the envelope. `installSource` is read when the event is sent, so a marker that an earlier command declared and `~/.reticle/install-source` remembered is on the row.

> **Trap:** before 3.8.0 the event went out on the first command of any kind. Agents often run `--version` first with no marker, so many older rows read `unknown`. For an older machine, read its route from the first `installSource` that is not `unknown` on any of its events.

```json
{
  "v": 3,
  "version": "3.8.0",
  "ci": false,
  "os": "darwin",
  "tzOffsetMin": 60,
  "projectId": "aaaaaaaabbbbbbbbccccccccdddddddd",
  "projectIdSource": "git_origin",
  "installSource": "npx_skill",
  "accountState": "signed_out",
  "linked": false,
  "launch": "npx"
}
```

There is no uninstall event. npm 7 and pnpm run no uninstall script. Infer churn from inactivity.

## cli_command_run

**When:** a `reticle` subcommand runs. Not for the internal `_daemon` spawn, and not for `mcp`, the agent's transport. Sent from `reportCliRun` in `server/src/telemetry/cli-telemetry.ts`. **Why:** which commands people and agents use. `verify` and `gate` mean much more than `status`. **Unit:** one command run.

| Field | Type | Meaning |
| --- | --- | --- |
| `command` | string | The subcommand, from the closed list of known commands. Anything else is `unknown`. |
| `flags` | string list, up to 16 | The names of the flags that were present. Never their values. |
| `actor` | `TelemetryActor` | `agent` when a coding agent's marker is in the environment, else `human`. Versions before 3.8.0 send no `actor`. |

```json
{ "command": "gate", "flags": ["--since"], "actor": "agent", "client": "claude_code" }
```

## daemon_started

**When:** the daemon comes up. Sent from `server/src/telemetry/daemon-telemetry.ts`. **Why:** the denominator of every rate per daemon run. **Unit:** one daemon run. Most runs are an MCP spawn that never sees an app. **Fields:** the envelope, with `sessionId`, and one scalar.

| Field | Type | Meaning |
| --- | --- | --- |
| `spawnMethod` | `DaemonSpawnMethod`, optional | How the parent started the daemon. `detached`: a detached child, the start on macOS and Linux. `wmi`: Windows only, started through WMI, outside the Job Object of the parent. `wmi_fallback`: Windows only, the WMI start failed and the parent used the detached start. On Windows a detached daemon stays in the job of its parent and stops when that job closes. Absent for a daemon that started in the foreground, and from older senders. |

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000001",
  "installSource": "plugin",
  "client": "claude_code",
  "spawnMethod": "wmi"
}
```

## project_profiled

**When:** 5 seconds after `daemon_started`, once for each run. Sent from `server/src/telemetry/daemon-telemetry.ts`. **Why:** the stack and size of the project, and how much of Reticle it uses. **Unit:** one daemon run. Deduplicate on `projectId` before you count projects.

| Field | Type | Meaning |
| --- | --- | --- |
| `stack` | string, optional | The framework from `package.json`. |
| `stackSource` | `cwd` or `workspace` | Where the stack was found. |
| `stackUnknownReason` | `StackUnknownReason`, optional | Why there is no `stack`. Present only when `stack` is absent. |
| `stackMajor` | int, optional | The major version only. |
| `size` | `ProjectSize` | `tiny`, `small`, `medium`, `large` or `huge`. |
| `monorepo` | boolean, optional |  |
| `git` | `GitState` | `none`, `local_only` or `remote`. |
| `forge` | `RepoForge`, optional | `github`, `gitlab`, `bitbucket`, `azure`, `sourcehut`, `codeberg` or `self_hosted`. Never a private host name. |
| `ageWeeks` | int, optional | Whole weeks since the first commit. |
| `flowCount`, `baselineCount`, `visualBaselineCount`, `runCount`, `capsuleCount` | int | How many of each artifact the project has. |
| `hasContract` | boolean | A `.reticle/contract.json` is checked in. |
| `initialized` | boolean, optional | `reticle init` ran here. Absent means an older sender, never `false`. |
| `appConnectedBefore` | boolean, optional | An app for this project and port connected before. Absent means not measured. |
| `featuresUsed` | string list, up to 24 | The feature families the project used. |
| `featureDepth` | number, 0 to 1 | The share of feature families in use. |

> **Trap:** a daemon that is killed in its first 5 seconds sends no `project_profiled`.

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000001",
  "project_stack": "next",
  "project_stackMajor": 15,
  "project_stackSource": "cwd",
  "project_size": "medium",
  "project_git": "remote",
  "project_forge": "github",
  "project_flowCount": 3,
  "project_runCount": 12,
  "project_initialized": true,
  "project_appConnectedBefore": true,
  "project_featuresUsed": ["flows"],
  "project_featureDepth": 0.25
}
```

## session_progress and daemon_stopped

**When:** `session_progress` goes out every 5 minutes from a live daemon that did something in that window, and once from the MCP proxy when its input ends (`server/src/telemetry/proxy-telemetry.ts`). `daemon_stopped` goes out once, at a clean exit, and the exit waits for it. Both are sent from `server/src/telemetry/daemon-telemetry.ts`. **Why:** what a session did, as one row for each window. **Unit:** one window (`session_progress`) or one clean exit (`daemon_stopped`).

The block is `session`, a `SessionSummary`. Every count is windowed: it counts only what happened since the last event of the same `sessionId`. A session's total is the sum over all its `session_progress` rows and its one `daemon_stopped` row. The contract has the full summing rule.

| Field | Type | Meaning |
| --- | --- | --- |
| `durationMs` | int | How long the daemon was up. |
| `toolCalls`, `toolCounts` | int, map | Tool calls this window, and the calls for each tool name. |
| `toolErrors`, `errors` | int, list | Failed calls, and their distinct error shapes: `fingerprint`, `count`, the message with variables removed, and `tool`. |
| `sdkFailures`, `sdkErrors` | int, list | Failures that the page SDK reported. |
| `verifications`, `bugsFound`, `bugKinds` | int, int, map | Verdicts and defects this window. |
| `noSessionErrors` | int, optional | Calls that failed because no app was there to reach. |
| `postSocketFailures`, `postRetriesSaved` | int, optional | Proxy POSTs that failed at the socket, and how many a retry saved. |
| `consecutiveRepeats` | map, optional | The longest run of back-to-back calls of each tool. |
| `abandonedActions` | int, optional | Actions with no verdict after them. |
| `toolParams` | map, optional | Which parameters each tool received, by name. A parameter whose values are our own enum carries the value: `action:click`. On `reticle_run`, `tool:<name>` is the tool it called, from `ReticleTool`, else `tool:other`. Before 3.9.0 it was a bare `tool`. |
| `connections` | map, optional | Browser and lease connection attempts, successes and failures. |
| `toolTiming` | map, optional | `totalMs` and `maxMs` for each tool. |
| `busyMs`, `browserMs`, `browserCommands`, `peakConcurrentTools` | int | Time in tools, time waiting on the browser, browser commands, most calls in flight. |
| `unknownToolCalls`, `unknownTools` | int, map | Calls for a tool that does not exist, and the names. |
| `machine` | `MachineSnapshot`, optional | Memory, load and CPU count. No host name, user or path. |
| `clients`, `clientVersions` | list, map | The MCP clients seen, and their versions. |
| `surface` | string, optional | The tool surface that was live. |
| `realmConnects` | map, optional | Sessions that joined this window, by realm (`TelemetryRuntime`): `web` (a page in a browser), `electron`, `tauri`, `computer` (an application), `terminal` (a command-line program) or `other`. Each session counts once, at its first health event that names a realm. Absent when none joined. New in 4.0. |
| `realmToolCalls` | map, optional | Tool calls this window, by the realm of the session each call drove (else the one it named). A call on no session is in `toolCalls` only. New in 4.0. |
| `appConnects` | int | How many times a session connected: a page SDK, the computer or a terminal (`realmConnects` splits them). **Session lifetime, not windowed.** `0` means no app ever connected to this daemon run. |
| `msToFirstApp` | int, optional | Ms from daemon start to the first app. |
| `toolCallsBeforeApp` | int, optional | Tool calls that came before the first app connected. **Session lifetime, not windowed.** Absent when there were none. With `appConnects: 0`, it is the shape of an agent that worked against a daemon with no app. |
| `sdkVersion` | string, optional | The SDK version of the last page that connected, from its handshake. Our release number, or `other`. |
| `feedbackPrompted` | int, optional | How often Reticle asked for feedback. |
| `errorClasses`, `errorsRecovered`, `errorsRepeated` | map, int, int | Error buckets, and whether the next call worked. |
| `nudgesShown` | map, optional | The platform and Harness advisories shown, by `AgentNudgeKind`. |
| `updateNudged`, `updateOffered` | boolean, string | An agent was told about a newer version, and which one. |
| `hudControls`, `hudViewMs`, `hudPanelMs`, `hudSlides`, `hudJourney`, `hudJourneyCut` | maps, list, `true` | How a person used the in-page HUD, by ids from the closed `HUD_CONTROLS`. |
| `final` | boolean | `true` on `daemon_stopped`, `false` on `session_progress`. |
| `endReason` | final only | `never_used`, `client_left`, `explored`, `verified` or `abandoned`. |
| `exit` | final only | `idle`, `signal` or `unknown`. |
| `endedWithVerdict` | boolean, final only | The session produced a verdict. Sent as `false`, not omitted. |
| `lifetimeToolCalls`, `lifetimeVerifications`, `lifetimeBugsFound` | int, final only | Totals for the whole run. Never sum them. |

> **Trap:** do not count sessions with `daemon_stopped` alone. Most of its rows are `endReason: never_used` with `exit: idle`: a daemon that started and timed out. A daemon that served a tool call does not idle-exit, so it rarely reaches a clean stop. Count runs with `daemon_started`. Count working runs as the `sessionId`s that have a `session_progress` row or a verdict.

> **Trap:** the proxy's `session_progress` comes from a different process. It has its own `sessionId` and carries only the proxy's counts.

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000001",
  "session_final": true,
  "session_durationMs": 1830000,
  "session_toolCalls": 2,
  "session_toolCounts": { "reticle_session": 2 },
  "session_toolErrors": 2,
  "session_noSessionErrors": 2,
  "session_verifications": 0,
  "session_appConnects": 0,
  "session_toolCallsBeforeApp": 2,
  "session_endReason": "abandoned",
  "session_exit": "idle",
  "session_endedWithVerdict": false,
  "session_lifetimeToolCalls": 2,
  "session_lifetimeVerifications": 0,
  "session_lifetimeBugsFound": 0
}
```

## verification_completed

**When:** a verdict tool returns a verdict (`runTool` in `server/src/surface/tools/invoke-tool.ts`), or the spec runner finishes a check (`server/src/telemetry/run-telemetry.ts`). **Why:** the north-star step: an app was verified. **Unit:** one verdict. Several producers share this kind.

| Field | Type | Meaning |
| --- | --- | --- |
| `via` | string | The tool that produced the verdict. |
| `verified` | string | `yes`, `no`, `unknown` or `no-fault`. Reticle's honesty grade. |
| `passed` | boolean | The assertion held. Not the same as `verified`. |
| `falseGreenCaught` | boolean | `passed` and `verified: no`: a green that another channel refuted. |
| `durationMs` | int, optional |  |
| `browser` | string, optional | `headless`, `headed` or `attached`. |
| `brand` | `BrowserBrand`, optional | `chrome`, `edge`, `arc`, `dia`, `brave`, `opera`, `firefox`, `safari` or `other`. Absent when the page did not say. |
| `reason` | `VerifiedReason`, optional | Which clause of the honesty rule decided the verdict. Absent means unclassified. |
| `uncleanLoss` | `CaptureLoss`, optional | What was lost when `reason` is `unclean_capture`. |
| `driven` | `VerificationDriver`, optional | `harness` when Reticle's own drive produced the verdict. |
| `sdkVersion` | string, optional | The page SDK version from its handshake: our release number, or `other`. Compare it with the envelope `version` to find verdicts on a page that is older than the daemon. |
| `runtime` | `TelemetryRuntime`, optional | Where the verdict was taken: `web` (a page in a browser), `electron`, `tauri`, `computer` (an application read through the operating system), `terminal` (a command-line program, joined with `reticle-computer --command`; before 4.0 it was `computer`) or `other` (a realm that a host registered; its name is not sent). |

> **Trap:** split the producers before you count. `browser: headless` with `via: reticle_flow_verify` is the spec runner. `driven: harness` is the Harness. A `reticle_flow_replay` verdict carries a `reason` from this version on (older rows have none, so segment by version), and its `verified` follows the reason: an `ok` replay whose channels disagreed is `no`, and one whose flow asserts nothing is `unknown`. A suite verdict carries no reason. A scripted client can send thousands of verdicts in a day from one machine, so report verdict machines next to verdict rows.

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000002",
  "actor": "agent",
  "client": "codex",
  "verification_via": "reticle_act_and_wait",
  "verification_verified": "yes",
  "verification_passed": true,
  "verification_falseGreenCaught": false,
  "verification_reason": "proved",
  "verification_browser": "attached",
  "verification_brand": "chrome",
  "verification_durationMs": 640,
  "verification_sdkVersion": "3.7.1"
}
```

## bug_found

**When:** a tool result or a spec run contains a defect. Sent from `runTool` in `server/src/surface/tools/invoke-tool.ts` and from `server/src/telemetry/run-telemetry.ts`. **Why:** the value that Reticle delivers. **Unit:** one hit of one defect.

| Field | Type | Meaning |
| --- | --- | --- |
| `source` | `BugSource` | `contradiction`, `crawl`, `replay` or `assertion`. |
| `kind` | string | The finding kind from core's vocabulary, for example `signal-contradicted`. |
| `falseGreen` | boolean | The defect looked like a success. |
| `tool` | string, optional | The tool that found it. |
| `repeat` | boolean | This kind was reported before in this session. |
| `attribution` | `BugAttribution` | `app`, `request`, `reticle` or `unclassified`. Always present. |
| `fingerprint` | string, optional | An 8-character hash of the kind and route. |
| `occurrence` | int, optional | Which hit of this `fingerprint` in the session, from 1. Count `occurrence: 1` for distinct defects. |
| `runtime` | `TelemetryRuntime`, optional | The runtime of the session where it was found, as on `verification_completed`. |

The payload never carries a selector, a URL or a description of the app.

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000002",
  "bug_kind": "ui-advanced-request-failed",
  "bug_source": "contradiction",
  "bug_tool": "reticle_act_and_wait",
  "bug_attribution": "app",
  "bug_falseGreen": false,
  "bug_repeat": false,
  "bug_fingerprint": "a1b2c3d4",
  "bug_occurrence": 1
}
```

## tool_refused

**When:** a tool refuses a call. Sent from `server/src/telemetry/tool-refused.ts`. At most 50 for each daemon run. **Why:** why an agent that drives does not reach a verdict. **Unit:** one refused call, first 50 in a run.

| Field | Type | Meaning |
| --- | --- | --- |
| `tool` | string | The tool that refused. |
| `reason` | `RefusalReason` | `no_session`, `no_match`, `unsupported`, `bad_args`, `not_ready` or `other`. |
| `noSessionReason` | `NoSessionReason`, optional | For `no_session` only: which situation. |
| `detail` | `RefusalDetail`, optional | The cause inside `reason`, from the recovery table: `no_session`, `multiple_sessions`, `unknown_session`, `scope_mismatch`, `session_gone`, `throttled`, `command_timeout`, `nav_failed`, `pool_unavailable`, `pool_shut_down`, `chromium_missing`, `chromium_path`, `token_required`, `missing_baseline`, `missing_recording`, `stale_ref`, `stale_ref_after_edit`, `unissued_ref`, `no_such_option`, `target_missed`, `ambiguous_target`, `flow_step_missing`, `unsupported_surface`, `hover_needs_pointer`, `not_editable`, `confirm_dangerous`, `covered_target`, `wrong_target`, `production_policy`, `owner_limit`, `bad_arguments`, `invalid_name`, `harness_off`, `harness_locked`. Absent when no recovery rule matched the message, and on a refusal that diagnosed itself. |
| `retried` | boolean | The call before this one was the same tool, also refused. |
| `params` | string[], optional | The names of the arguments the refused call passed (at most 16). An argument whose value is one of our own enums carries it, as `action:list`, or `action:other` for a value not on the list. Never any other value. Absent when the call passed none. |

> **Trap:** `noSessionReason` is absent on many `no_session` rows. Absent means the refusal named no situation, not that the cause was simple.
>
> **Trap:** `detail` arrives from this version on. Older rows have no `detail`, so segment by version before you split `not_ready` by cause.

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000002",
  "refusal_tool": "reticle_assert",
  "refusal_reason": "no_session",
  "refusal_noSessionReason": "tab_gone",
  "refusal_detail": "session_gone",
  "refusal_retried": false
}
```

## mcp_client_connected

**When:** an MCP client completes its handshake and names itself. Once for each proxy process: a reconnect of the same proxy sends nothing. Sent from `server/src/telemetry/mcp-connection.ts`. **Why:** which agents attach, and what the agent saw when it arrived. **Unit:** one proxy process on one daemon run.

| Field | Type | Meaning |
| --- | --- | --- |
| `reconnect` | boolean | `false` for the first attach to this daemon, `true` after. |
| `daemonAgeMs` | int | How long the daemon was up before this attach. |
| `client` | string, optional | The client's own name, at most 64 characters. |
| `appConnected` | boolean, optional | An app was already attached. Absent means not measured. |
| `proxyId` | string, optional | The id of the proxy process that attached. The same id is on that proxy's `mcp_connection_lost` and `mcp_proxy_exited` rows. |

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000001",
  "client": "cursor",
  "connection_client": "cursor-vscode",
  "connection_reconnect": false,
  "connection_daemonAgeMs": 1200,
  "connection_appConnected": false,
  "connection_proxyId": "9a9a9a9a-0000-4000-8000-000000000001"
}
```

## mcp_connection_lost

**When:** the MCP proxy loses its daemon. At most once for each stage and class (benign or fault) in a proxy process. The planned idle exit sends no `first` row. Sent from `server/src/surface/mcp/faults/mcp-outage.ts`. **Why:** transport stability. **Unit:** one stage of one outage in one proxy process.

| Field | Type | Meaning |
| --- | --- | --- |
| `stage` | `OutageStage` | `first`, `budget_spent` or `recovered`. |
| `reason` | `OutageReason` | `sse_ended`, `daemon_shutdown`, `sse_error`, `sse_aborted`, `sse_closed`, `sse_reset`, `connect_error` or `other`. |
| `attempts` | int | Reconnects tried when this was reported. Always 1 on `first`. |
| `pendingLost` | int | In-flight tool calls the drop killed. Sent also when it is zero. |
| `errCode` | `OutageErrCode`, optional | `ECONNRESET`, `ECONNREFUSED`, `EPIPE`, `ETIMEDOUT` or `other`. |
| `responded` | boolean, optional | The stream got a response before it failed. |
| `proxyId` | string, optional | The proxy process. Join it to `connection_proxyId` on `mcp_client_connected` to find the daemon's `sessionId`, the client and the project. |

> **Trap:** `daemon_shutdown` is the planned idle exit, not a fault. Versions before 3.8.0 send a `first` row for it. Remove those rows before you read an outage rate. Count `first` with a matching `recovered` as a short drop, and `budget_spent` with no `recovered` as tools that did not come back.

```json
{
  "outage_stage": "first",
  "outage_reason": "sse_reset",
  "outage_attempts": 1,
  "outage_pendingLost": 1,
  "outage_errCode": "ECONNRESET",
  "outage_responded": true,
  "outage_proxyId": "9a9a9a9a-0000-4000-8000-000000000001"
}
```

## mcp_proxy_exited

**When:** the MCP proxy process ends: its input ended, it was idle, its client went away many times, or a wake failed. Sent from `server/src/telemetry/proxy-telemetry.ts`, and the exit waits for it. **Why:** how often the agent loses its tools because the proxy left. `mcp_connection_lost` cannot see this. **Unit:** one proxy process.

| Field       | Type              | Meaning                                                    |
| ----------- | ----------------- | ---------------------------------------------------------- |
| `reason`    | `ProxyExitReason` | `stdin_end`, `idle`, `client_gone_storm` or `wake_failed`. |
| `uptimeMs`  | int               | How long the proxy ran.                                    |
| `drops`     | int               | How many times it lost its daemon stream.                  |
| `toolCalls` | int               | How many `tools/call` requests it carried.                 |
| `proxyId`   | string, optional  | The proxy process.                                         |

```json
{
  "proxyExit_reason": "stdin_end",
  "proxyExit_uptimeMs": 5400000,
  "proxyExit_drops": 2,
  "proxyExit_toolCalls": 31,
  "proxyExit_proxyId": "9a9a9a9a-0000-4000-8000-000000000001"
}
```

## daemon_died_unclean

**When:** a daemon start finds the pidfile of a daemon that never stopped cleanly. Sent from `server/src/telemetry/proxy-telemetry.ts`, called from `spawnDaemon` in `server/src/command/daemon/daemon.ts`. **Why:** how often a daemon dies with no clean stop, and why: a reboot, a killed process tree, a memory kill, or a crash at startup. **Unit:** one dead daemon found.

The new start reads the dead daemon's log before it rotates it (`server/src/command/daemon/lifetime/death-cause.ts`). Only lines written since the dead daemon started count, because the log is append-only across launches. Every field except `ageMs` is absent when the log cannot say.

| Field | Type | Meaning |
| --- | --- | --- |
| `ageMs` | int | Time from the dead daemon's start to this discovery. No pid, no port. |
| `end` | enum | How its log says it ended: `died_silently` (the heartbeat stopped), `signalled`, `clean`, `alive`, `start_failed` (it logged a failed start before its first heartbeat), or `unknown` (no heartbeat and no failed start). |
| `silentMs` | int | Time from its last heartbeat to this discovery. Short, with `sessions` or `served`: it died while in use. Long: a reboot or a sleep. |
| `signal` | string | The signal it logged, such as `SIGTERM`. A signal name only. |
| `sessions` | int | Browser sessions connected at its last heartbeat. |
| `served` | bool | Whether it had served any tool call by its last heartbeat. |
| `rssMb` | int | Its resident memory at its last heartbeat, in MB. |
| `error` | string | The Node error code of a failed start or a crash, such as `EADDRINUSE`. The code only, never the message, which can hold a path. |
| `startupError` | enum | Where the start failed, from core's closed `DaemonStartupError`: `listen` (the bind of the port failed) \| `start` (another failure of the start) \| `uncaught_exception` \| `unhandled_rejection` \| `before_log` (Node stopped the process before its first log line, for example on a failed import). Present only with `end: start_failed`. Never the message. |

```json
{
  "daemonDeath_ageMs": 7200000,
  "daemonDeath_end": "died_silently",
  "daemonDeath_silentMs": 12000,
  "daemonDeath_sessions": 1,
  "daemonDeath_served": true,
  "daemonDeath_rssMb": 210
}
```

A daemon that could not bind its port:

```json
{
  "daemonDeath_ageMs": 140,
  "daemonDeath_end": "start_failed",
  "daemonDeath_startupError": "listen",
  "daemonDeath_error": "EADDRINUSE"
}
```

## wake_refused

**When:** the proxy finds its daemon port held by a program that is not Reticle, or by a Reticle daemon for another project. Once for each proxy process. Sent from `server/src/telemetry/proxy-telemetry.ts`, called from `server/src/command/cli/mcp-command.ts`. **Why:** how often a wake is refused, and by what. **Unit:** one proxy process.

| Field      | Type                  | Meaning                       |
| ---------- | --------------------- | ----------------------------- |
| `presence` | `WakeRefusalPresence` | `foreign` or `other_project`. |

```json
{ "wakeRefusal_presence": "other_project" }
```

## app_instrumented

**When:** the first app session reaches this daemon run. Sent from `server/src/telemetry/app-instrumented.ts`. **Why:** the second half of the install: a page with the SDK reached the daemon. **Unit:** one daemon run.

| Field | Type | Meaning |
| --- | --- | --- |
| `initialized` | boolean | `reticle init` ran here. |
| `agentAttached` | boolean | An MCP client was attached when the app arrived. |
| `msToFirstApp` | int | How long the daemon was up with no app. |
| `firstEver` | boolean, optional | `true` only on the first `app_instrumented` for this machine and project, claimed on disk under `~/.reticle/firsts/`. |

The failure side is a set difference: `daemon_started` minus `app_instrumented`, joined on `sessionId`.

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000003",
  "instrumentation_initialized": true,
  "instrumentation_agentAttached": true,
  "instrumentation_msToFirstApp": 42000,
  "instrumentation_firstEver": true
}
```

## init_completed

**When:** `reticle init` ends, with success or failure. Sent from `server/src/telemetry/init-telemetry.ts`. **Why:** whether the install works outside our fixtures. **Unit:** one `init` run.

| Field | Type | Meaning |
| --- | --- | --- |
| `ok` | boolean |  |
| `reason` | string, optional | The classified cause of a failure. Never a raw error or a path. |
| `stack` | string, optional | The framework that `init` found. |
| `mcpRegistered` | boolean, optional | The MCP registration step worked. |
| `confirmation` | `InitConfirmation`, optional | What `init` saw after it wrote files: `connected`, `no_daemon`, `no_session`, `no_page`, or `dev_server_not_started` (the files are written, and the machine kept the dev server from starting: `stop` is `port_busy` or `split_loopback`; `ok` is `true`, because the project is wired). |
| `stop` | `InitStop`, optional | The step where runtime `init` stopped. With `reason` `app_connection`, or with `confirmation` `dev_server_not_started` (before 3.10.1, `reason` `dev_server`). With `ok` true, `manual_snippet` marks a project with no package.json: `init` wrote its config and left the page snippet for a person to paste. Before this value, that run was `ok` false with `reason` `no_package_json`, so compare across that release with `manual_snippet` split out. |

```json
{
  "init_ok": false,
  "init_reason": "dev_server",
  "init_stop": "port_busy",
  "init_stack": "vite",
  "init_mcpRegistered": true,
  "installSource": "skill_file"
}
```

## onboarding_step

**When:** a step of the install script, the tour or the first run starts, completes, fails, is skipped or is abandoned. Sent from `server/src/telemetry/onboarding-funnel.ts`. The first-run steps of the daemon come from `server/src/telemetry/onboarding-firsts.ts`. **Why:** where setup stops. **Unit:** it depends on the step.

| Steps | Unit |
| --- | --- |
| `install/*` | one install-script run |
| `first_look`, `first_act`, `first_verdict`, `driven`, `app_connected`, `verdict_produced` | once for each machine and project, with `firstEver: true`. Once for each process when the home cannot be written. |
| `next_step_offered` | one offer, then one `completed` row when the agent's next call follows it |
| `flow_recorded` | once for each daemon run, status and reason |
| other steps | one CLI run |

| Field | Type | Meaning |
| --- | --- | --- |
| `phase` | `OnboardingPhase` | `install`, `onboard` or `first_run`. |
| `step` | closed enum | A step name from `OnboardingSteps` in `core/src/onboarding.ts`. |
| `status` | `OnboardingStepStatus` | `started`, `completed`, `failed`, `abandoned` or `skipped`. |
| `elapsedMs` | int, optional | Absent means not measured, never zero. |
| `reason` | string, optional | The classified cause of a failure. |
| `stack` | string, optional | The framework. |
| `unattended` | boolean, optional | Nobody was asked anything. |
| `firstEver` | boolean, optional | The first time this machine and project passed this step. |
| `offered` | `NextStepOffered`, optional | Only on `next_step_offered`: `lease` or `init_consent`. |
| `nextFollowed` | boolean, optional | Only on a `completed` `next_step_offered`: the agent's next call did the offered step. |
| `stop` | `OnboardingStop`, optional | Only on a `failed` row: why the path to a first verdict stopped. See [Stops](#stops). |

| Phase | Steps, in order |
| --- | --- |
| `install` | `script_started`, `runtime_ready`, `cli_installed`, `agents_detected`, `mcp_registered` |
| `onboard` | `tour_started`, `concept_shown`, `first_look`, `first_act`, `first_verdict` |
| `first_run` | `project_detected`, `next_step_offered`, `instrumented`, `app_connected`, `driven`, `flow_recorded`, `verdict_produced` |

> **Trap:** `first_verdict` and `verdict_produced` record the same fact from two phases. Use one of them.

### Stops

A stop is a `failed` row with `stop` set. `stop` comes from the closed `OnboardingStop` in `core/src/onboarding.ts`. Each name has one detection point. A stop that no code can detect, such as a sign-in wall, is not on the list. Count stops with `onboarding_stop IS NOT NULL`. Do not count them by `status`: a failed `init` can also send the older `instrumented` row with no `stop`.

| `stop` | Step | Detection point |
| --- | --- | --- |
| `no_node` | `install/runtime_ready` | `check_node` in `install/install.sh` and `install/install.ps1`, drained by `drainInstallTrace` |
| `node_too_old` | `install/runtime_ready` | the same, when the version is below the minimum |
| `cli_install_failed` | `install/cli_installed` | `install_cli` in the installers: no npm, a failed `npm install`, or no `reticle` on PATH |
| `mcp_not_registered` | `install/mcp_registered`, or `first_run/instrumented` from `init` | `setupMcp` in `server/src/command/setup/setup-mcp.ts`, when no detected agent got the server; or `init` reason `mcp_registration` |
| `no_web_app` | `first_run/project_detected` | `init` reason `no_package_json` |
| `setup_failed` | `project_detected`, `instrumented` or `app_connected` | `init` reason `malformed_package_json`, `preflight`, `dependency_install` or `bridge_occupied` |
| `dev_server_failed` | `first_run/app_connected` | `init` reason `dev_server`. `init_completed.init_stop` names the step. |
| `app_not_connected` | `first_run/app_connected` | `init` reason `app_connection`. `init_completed.init_stop` names the step. |
| `interrupted` | `first_run/app_connected` | `init` reason `interrupted` (Ctrl-C) |
| `agent_not_restarted` | `onboard/first_look` | `restartNotice` in `server/src/command/setup/init/init-runtime.ts`: the agent that ran `init` does not have the tools |
| `chromium_unavailable` | `first_run/driven` | `recordConnectAttempt` in `server/src/telemetry/session-metrics.ts`, on `chromium_missing` or `playwright_missing`. `reason` holds which. |
| `unclassified` | `instrumented` or `app_connected` | `init` reason `runtime_error`, `other`, or none. The unknown bucket. |

Bare `reticle` in a folder that is not wired (`server/src/command/cli/first-verdict-node.ts`) sends three of these stops with `reason` `first_verdict`: `no_web_app` (no app here and no single dev server running), `dev_server_failed` (the dev script did not serve a page) and `app_not_connected` (the Reticle browser could not open the page). Tell them from an `init` stop by `reason`.

Every `init` stop comes from `reportInitOutcome` in `server/src/telemetry/init-telemetry.ts`, with the `init` reason in `reason`. **Unit:** an installer stop is one installer run. Any other stop is sent once for each process and name.

A stop says where the path was blocked when Reticle saw it. A later `completed` row on a later step means the person got past it. `agent_not_restarted` can come from an `init` that worked.

### Eligibility

Eligibility is on rows that exist. It needs no field of its own. Deduplicate on `anonymousId`.

| Fact | Read it from |
| --- | --- |
| A web app was found | `project_profiled` with `project_stack` set |
| No web app here | `project_profiled` with `project_stackUnknownReason` `no_app_found` or `workspace_root_no_apps`, or the stop `no_web_app` |
| Not known | `project_stackUnknownReason` `manifest_unrecognised`, `workspace_apps_unrecognised` or `discovery_failed` |
| CI or a container | `ci = true`, or `automation` set, on any row |

```json
{
  "onboarding_phase": "first_run",
  "onboarding_step": "next_step_offered",
  "onboarding_status": "completed",
  "onboarding_offered": "init_consent",
  "onboarding_nextFollowed": true
}
```

## hud_viewed and hud_signin_prompted

**When:** a HUD page or the account menu opens (`hud_viewed`), or the HUD shows a sign-in or link ask (`hud_signin_prompted`). Sent from `server/src/telemetry/hud-events.ts`, deduplicated in `server/src/telemetry/hud-metrics.ts`. **Why:** which HUD pages people use, and who sees the sign-up ask. **Unit:** one page, or one prompt surface, for each daemon run. The Agent Log that the HUD opens by itself is not a view.

| Field | Type | Meaning |
| --- | --- | --- |
| `view` | `HudPanel`, `hud_viewed` only | `chat` (Agent Log), `flows`, `notes`, `harness`, `report` (Impact), `settings` or `account`. |
| `surface` | `HudPromptSurface`, `hud_signin_prompted` only | `rail`, `harness` or `header` (the old page HUD), or `panel` (the Sign in on the 4.0 control panel's Settings). |
| `tabs` | `CountBucket` | Tabs with a HUD at that time. |

**From 4.0, the page shows the control panel, not the old HUD.** Read HUD use across 4.0 with this map, or start a new baseline at 4.0:

| 4.0 panel | Reported as | Old HUD |
| --- | --- | --- |
| Now tab, Activity tab | `view: chat` | the Agent Log |
| Impact tab | `view: report` | Impact |
| Memory tab | `view: flows` | Flows (Notes is a button on Memory now: `panel.notes-start`) |
| Settings tab | `view: settings` | Settings |
| a press | `hudControls` id `panel.<act>`, `panel-tab.<tab>`, `panel-setting.<key>` | the old `data-reticle-*` ids |

The 4.0 panel sends no `view: harness`, `view: notes` or `view: account`, and no `surface: rail` or `surface: harness`: those pages are gone. A drop in them at 4.0 is the new panel, not people using the HUD less. The browser sends these from `adapters/realm/browser/src/page-hud/page-telemetry.ts`.

```json
{ "sessionId": "5e5e5e5e-0000-4000-8000-000000000003", "hud_view": "report", "hud_tabs": "1" }
```

## platform_linked

**When:** a project on this machine is bound to a workspace for the first time. Sent from `server/src/telemetry/platform-linked.ts`. **Why:** the join from open source to the platform. **Unit:** one new binding. A re-run against the same project sends nothing.

| Field | Type              | Meaning                     |
| ----- | ----------------- | --------------------------- |
| `via` | `PlatformLinkVia` | `connect`, `hud` or `link`. |

```json
{ "link_via": "connect", "workspaceId": "org_fake0001", "linked": true, "accountState": "linked" }
```

## harness_run

**When:** a Harness run starts, and again when it ends. Sent from `server/src/telemetry/harness-run.ts`. **Why:** the Harness funnel by source. **Unit:** one `started` and one `completed` row for each run.

| Field | Type | Meaning |
| --- | --- | --- |
| `phase` | `HarnessRunPhase` | `started` or `completed`. |
| `source` | `HarnessRunSource` | `agent`, `hud`, `dashboard`, `cli_try` or `plan`. |
| `hosted` | boolean | The platform drives the run. |
| `outcome` | `HarnessRunOutcome`, completed only | `proved`, `not_proved`, `failed`, `blocked` or `stopped`. |
| `journeys`, `replayed` | `CountBucket`, completed only | Journeys answered, and how many replayed with no model. |
| `reason` | `HarnessRunReason`, optional | On `blocked` or `failed`: `not_linked`, `platform_unreachable`, `harness_off`, `no_credits`, `not_entitled`, `version_skew`, `broken` or `other`. |

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000004",
  "harness_phase": "completed",
  "harness_source": "hud",
  "harness_hosted": true,
  "harness_outcome": "blocked",
  "harness_reason": "no_credits"
}
```

## gate_completed

**When:** `reticle gate` ends, once for each run, on every path. Sent from `handleGate` in `server/src/command/cli/cli-flow-commands.ts` through `reportGateCompleted` in `server/src/telemetry/cli-telemetry.ts`. **Why:** `cli_command_run` says that the gate ran, and only this event says how it ended. **Unit:** one gate run. Not session-scoped: the gate is a one-shot command.

| Field | Type | Meaning |
| --- | --- | --- |
| `outcome` | `GateOutcome` | `pass`, `fail`, `nothing_to_check` or `regression`, one for each exit code (0, 1, 2, 3). `error` when the gate threw before it judged; that run exits 1. |
| `flowsChecked` | int, optional | The saved flows that the change affects, which the gate judged. Absent on `error`. |

`version` and `ci` are on the envelope of every event, so the block does not repeat them.

> **Trap:** in a Stop hook, `RETICLE_SKIP_GATE` turns a failed gate into exit 0. The event reports what the gate judged, so it still says `fail`. A process that is killed sends nothing.

```json
{
  "version": "3.9.0",
  "ci": true,
  "gate_outcome": "pass",
  "gate_flowsChecked": 3
}
```

## recording_completed

**When:** a lease acquired with `record: true` stops recording: on `reticle_lease { action: "release" }`, or on `reticle_session { action: "end" }` of that lease. Read off the tool's answer by `reportRecordingCompleted` in `server/src/telemetry/recording-completed.ts`, at the `runTool` chokepoint. **Why:** the 4.0 plan measures proof that is kept; this says how often a run is recorded, and whether the blur and the frame limits hold. **Unit:** one recording.

| Field | Type | Meaning |
| --- | --- | --- |
| `frames` | int | Frames kept on disk. |
| `droppedOverCap` | int | Frames left out because the recording reached 3000 frames. |
| `droppedUnconfirmed` | int | Frames left out because the page had not confirmed its blur after a navigation. |
| `droppedThrottled` | int | Frames left out by the frame-rate limit (about 10 a second). |
| `blurredFields` | int | Typed secrets the page blurred, at its last count. |
| `blurredShown` | int | Private data shown on the page that it blurred: email, card, phone, IBAN. |
| `blurredByRules` | int | Elements that the `.reticle.json` `recording.blur` selectors matched. |
| `chapters` | int | The agent's steps marked in the manifest. |
| `video` | boolean, optional | A `recording.mp4` was made, so ffmpeg is installed. |

> **Trap:** the tool's answer also holds the recording's folder, which names the person and the project. The reader takes the counts and nothing else; a test holds that the folder never reaches the event.

```json
{
  "version": "4.0.0",
  "recording_frames": 52,
  "recording_droppedOverCap": 0,
  "recording_droppedUnconfirmed": 3,
  "recording_droppedThrottled": 239,
  "recording_blurredFields": 1,
  "recording_blurredShown": 3,
  "recording_blurredByRules": 0,
  "recording_chapters": 4,
  "recording_video": true
}
```

## version_changed

**When:** a start of any `reticle` process runs a version that differs from the last version that ran on this machine, kept in `~/.reticle/last-version`. Also when `reticle update` or `reticle update --rollback` changes the version. Sent from `reportCliRun` in `server/src/telemetry/cli-telemetry.ts` and from `server/src/command/update/updater.ts`. The updater records the new version, so its move is not sent a second time. **Why:** upgrade adoption, and whether the update nudge caused it. **Unit:** one version move on one machine. The first start on a machine records the version and sends nothing.

| Field | Type | Meaning |
| --- | --- | --- |
| `from` | string | The last version that ran. |
| `to` | string | The version that runs now. |
| `direction` | string | `update` or `rollback`. |
| `nudged` | boolean, optional | An agent was told about exactly this version in the last 7 days. |

> **Trap:** before 3.8.0 the event came only from the updater, and an upgrade through `npx @reticlehq/server@latest` sent nothing. For older versions, compare `version` on a machine's events over time.

```json
{
  "version_from": "3.7.0",
  "version_to": "3.8.0",
  "version_direction": "update",
  "version_nudged": true
}
```

## runtime_crashed

**When:** an uncaught exception or an unhandled rejection reaches the top of the daemon. Sent from `server/src/command/daemon/daemon-resilience.ts`. A client disconnect (`EPIPE`, `ECONNRESET`, `ERR_STREAM_DESTROYED`) is not a crash. **Why:** stability. **Unit:** one fatal error that the process saw.

| Field | Type | Meaning |
| --- | --- | --- |
| `kind` | string | `uncaught_exception` or `unhandled_rejection`. |
| `errorType` | string, optional | The constructor name. |
| `fingerprint` | string, optional | A hash of the type and our own frames. |
| `message` | string, up to 300 | The message with every variable part replaced by `*`. |
| `frames` | string list, up to 12 | Reticle frames only, as `function@file:line`. |
| `tool`, `breadcrumb` | string, list | The tool in flight, and the tool calls before it. |
| `nodeVersion`, `arch`, `machine` |  | The runtime and the machine state. |
| `syscall`, `errno`, `loopback`, `port` |  | For a network error: the call, the symbolic code, a loopback target, and `reticle` or `other`. |
| `internalFrame` | string, optional | The innermost Node frame, only when no Reticle frame was left. |

> **Limit:** a killed process (SIGKILL, out of memory, a closed terminal) sends nothing. `daemon_died_unclean` is the trace of those.

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000005",
  "crash_kind": "unhandled_rejection",
  "crash_errorType": "Error",
  "crash_message": "connect ECONNREFUSED *.*.*.*:*",
  "crash_fingerprint": "ffff0000",
  "crash_frames": ["bridge.connect@bridge.js:10"],
  "crash_syscall": "connect",
  "crash_errno": "ECONNREFUSED",
  "crash_loopback": true,
  "crash_port": "reticle"
}
```

## feedback_submitted

**When:** an agent calls `reticle_session { action: "feedback" }`, or a person runs `reticle feedback`. Sent from `server/src/telemetry/feedback.ts`. Never sent without one of those two acts. **Why:** the qualitative channel. The only event with free text. **Unit:** one report.

| Field | Type | Meaning |
| --- | --- | --- |
| `source` | `FeedbackSource` | `agent` or `human`. |
| `kind` | `FeedbackKind` | `bug`, `gap`, `ambiguity`, `feature_request`, `improvement` or `experience`. |
| `text` | string, up to 4000 | The report, redacted on the machine. |
| `trace` | string, up to 8000 | Agent only: the calls behind the report. |
| `rating` | int 1 to 5, optional | Human only. |
| `need`, `impact`, `currentApproach` | string, optional | Why it is wanted, what gets better, and the workaround today. |
| `model`, `client`, `clientVersion` | string, optional | Self-reported by the agent, and the MCP client. |
| `stack`, `stackMajor`, `runtime`, `engine`, `driver`, `mcpScope` |  | Where it happened. `runtime` is a `TelemetryRuntime`: `computer` for a session of Reticle's computer. |
| `contact` | string, optional | A reply address, sent only when the person gave it for this purpose (`reticle feedback --contact`, or an agent that relays an address the user typed). Checked by core's `isFeedbackContact`. The one personal value that telemetry carries. |

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000006",
  "feedback_source": "agent",
  "feedback_kind": "gap",
  "feedback_text": "The assert did not see the toast after the modal closed.",
  "feedback_client": "claude-code",
  "feedback_stack": "next",
  "feedback_mcpScope": "user"
}
```

## identified

**When:** never, in this version. The command that sent it, `reticle identify`, was removed. Older versions can still send it. **Why:** it joined an anonymous machine id to a person who chose to give one. **Unit:** one declaration.

| Field     | Type               | Meaning                                                 |
| --------- | ------------------ | ------------------------------------------------------- |
| `context` | `UsageContextKind` | `company`, `side_project`, `open_source` or `learning`. |
| `company` | string, optional   |                                                         |
| `email`   | string, optional   |                                                         |

Reticle never infers an identity from a git remote, a git email or anything else.

---

## Checks before you add or change an event

1. Write the **Unit** for the event. If one user action can send many rows, add a counter to the session summary.
2. Give every failure and every stop a closed `reason`.
3. Put `sessionId` on every event that a daemon run owns, or a join key such as `proxyId` on an event from another process.
4. Add the field to the core schema, to `emit()` and to the `blocks` map, as [`contract.md`](contract.md) says.
5. Add a live check to `apps/e2e/specs/telemetry-events-test.mjs` that asserts the fields.
6. Add the kind or the field to this page and to [`docs/telemetry.md`](../../docs/telemetry.md).
7. Run `pnpm verify`, then `pnpm test:e2e`.

## Reticle Desktop: desktop_opened, desktop_task_ended, desktop_access_changed, desktop_tour_step, desktop_signin_changed

**When:** Reticle Desktop opened (`desktop_opened`), a task in it ended (`desktop_task_ended`), the person allowed or blocked an app or a command for agents in Settings, Permissions (`desktop_access_changed`), a step of the first-use tour was shown, skipped or finished (`desktop_tour_step`), or sign-in moved to another state (`desktop_signin_changed`). The app POSTs `{ event, desktop }` to `DESKTOP_EVENT_PATH` on the engine it bundles. The engine checks the body against `DesktopEventRequestSchema` in `@reticlehq/core` and sends it from `server/src/telemetry/desktop-events.ts`, so every opt-out applies. The app never talks to the telemetry service itself. **Why:** whether the desktop app is used, whether its tasks get the work done, whether people give agents access to their apps and commands (and to programs that run any code), and where a new person stops in first use: at sign-in, or at a step of the tour. The engine's own events (`harness_run`, `verification_completed`) say what ran; these say what the person saw. **Unit:** one open, one task, one change of access, one tour step, or one sign-in state. The desktop engine has its own machine id, which differs from the id of the same person's CLI engine.

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | string, `desktop_opened` only | The app's version, `MAJOR.MINOR.PATCH`. |
| `first` | boolean, `desktop_opened` only | The first open on this computer. |
| `signedIn` | boolean, `desktop_opened` only | Signed in to Reticle when it opened. |
| `from` | `DesktopTaskFrom`, `desktop_task_ended` only | `home`, `launcher` (Option+Space), `tour` or `chat` (more words in a task's chat). |
| `result` | `DesktopTaskResult`, `desktop_task_ended` only | `proved`, `broke` (a goal did not hold), `not_proved`, `answered` (words only, nothing ran) or `stopped`. |
| `actions` | `CountBucket`, `desktop_task_ended` only | How many actions the run did. |
| `access` | `DesktopAccessKind`, `desktop_access_changed` only | `app` (an app an agent may open) or `command` (a program it may run). Never its name. |
| `allowed` | boolean, `desktop_access_changed` only | Allowed (true) or blocked (false). |
| `broad` | boolean, `desktop_access_changed` only | A program that runs any code, such as `python3`, `bash` or `open`. |
| `tourStep` | `DesktopTourStep`, `desktop_tour_step` only | `welcome`, `your_work`, `first_task`, `watch`, `control`, `ask`, `proof`, `quick_task` or `ready`. |
| `tourAction` | `DesktopTourAction`, `desktop_tour_step` only | `shown`, `skipped` ("Skip the tour" at this step) or `finished` (the tour ended at its last step). |
| `signIn` | `DesktopSignIn`, `desktop_signin_changed` only | `starting`, `waiting_for_browser`, `signed_in`, `did_not_finish`, `offline` or `session_ended`. |

```json
{
  "sessionId": "5e5e5e5e-0000-4000-8000-000000000004",
  "desktop_from": "launcher",
  "desktop_result": "not_proved",
  "desktop_actions": "10+"
}
```
