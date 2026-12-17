---
title: 'Human-in-the-loop control'
description: 'Watch the agent’s live transcript, steer it mid-run, or end the session, all from inside the page itself.'
icon: hand
---

With the presenter on (`reticle.connect({ present: true })`), the floating panel in your page lets you watch the agent's live transcript and steer it: **pause** it (its next action tool refuses until you resume) or **end** the session. You can also open **Memory**, select **Pin notes on the page**, and click a broken element. The agent gets the element and its source `file:line`.

When you run with the presenter on (`reticle.connect({ present: true })`), the floating panel is a **two-way control surface**. You watch the agent's live transcript _and_ can steer it (pause it or end the session) without leaving the page. To give the agent an instruction, talk to it in its own window. The panel sends only notes pinned to elements, and the pause and end controls. There's also a clean, unmistakable "session ended" signal for both you and the agent.

## Watch the testing score climb (the live verdict tally)

The panel header shows a running **✓N ✗M** tally: the verdict score, live. It's hidden until the first verdict lands, then climbs as the agent verifies: every `reticle_assert`, every replayed flow step, every pass/fail outcome bumps it, and the side that just grew **pops** so you _feel_ the green (or red) arrive. The cursor flies, the log streams the journey, and the score ticks up. You see the agent working and the result landing, not just a final checkmark. It persists when the session ends, so the last thing on screen is what this run actually verified. Green that's earned, not asserted.

## The constraint that shapes the design

MCP is **pull-based**: the agent only receives data when it calls a tool. Reticle can't freeze the model mid-thought, but it **intercepts the agent's next tool call**, which is exactly when the agent would touch the page. That makes steering reliable:

- **Pause.** The agent's next `reticle_act` (single or `steps`) / `reticle_act_and_wait` **refuses to execute** and returns `{ paused: true, guidance: […], hint: "…" }`. The page is untouched until resume. _Read-only tools (`reticle_look`, `reticle_observe`) still work_, so the agent can look while paused.
- **End.** The session is over; the panel shows "Session ended" and clears.

## From the panel (the human)

The floating panel (bottom-center, `present: true`) gives you:

- **Pause / Resume**: one toggle. Paused turns the panel + page border **amber** with a `PAUSED` badge.
- **End** ends the session: panel turns **emerald**, shows `Session ended · <summary>`, then fades away.
- **Coding agent.** The Agent Log names the coding agent attached to Reticle (`Claude Code connected`, read from the MCP handshake). With no agent attached it says `No coding agent connected · a note waits until one connects` and offers **Copy prompt**, a prompt to paste into one. The run stays open when the agent leaves: the pointer tip says **Agent stopped answering** after 30 seconds, and a note you type waits until an agent connects.
- **Run Harness**, on the Harness page, drives the page as a person you pick: First-time visitor (the default), Returning power user, On a phone, slow connection, Keyboard only, Careless user (bad and unexpected input), Admin / settings, or Custom… in your own words. The pick is remembered per project. The agent hears about the drive on its next tool call (`harness`), with the `runId` to follow it.
- **Minimise (▾)** collapses the panel to a bar that streams only the live line; click the bar to restore.
- **Notes.** Open **Memory** and select **Pin notes on the page**. Click an element and type what is wrong. Press Enter to send or Esc to cancel. Reticle pins a numbered marker and gives the agent a structured mark.

## Notes: annotate the mistake where you see it

You don't have to describe a bug in prose. **Point at it.** The note captures the element's re-resolvable anchor _and_ the source `file:line` (when the framework stamped one), so the agent fixes the exact element and code, not a guess. The loop:

1. **You** add a note on the element and type the problem → Reticle emits a `HUMAN_MARK`.
2. **The agent** drains it with `reticle_session { action: "review" }`, getting note + element label + `source: { file, line }` + a ready-to-act `fix` hint. `reticle_session { action: "list" }` also reports `pendingMarks` so the agent notices notes.
3. **The agent** opens the file, fixes it, and calls `reticle_session({ action: "review", resolve: "<id>" })`. Use the id from the review result. Use `all: true` to include resolved notes.
4. **You** see **"✓ fixed: \<your note\>"** land in the panel. Note → fix → confirmation.

Reticle keeps the latest 500 notes in the project's `.reticle/notes.json`. A linked project syncs them to the dashboard. Until a tab names its project, only that tab can review its marks. Reticle writes them to the fallback notes file for dashboard sync. When the tab names its project, Reticle carries its marks and their status into the project.

After a reload or daemon restart, use a live session in the same project directory to resolve a mark by its project id. A mark made before the tab names its project gets a project id when it moves. Its first id still works in the original tab. Pinning the same text to the same anchor and route reopens the note.

See [`reticle_session { action: "review" }` in the usage guide](/usage) for the tool shape. Suppress the button with `annotate: false` if you don't want it.

## From the agent (the tools)

| Tool | Args | Effect |
| --- | --- | --- |
| `reticle_session { action: "end" }` | `{ summary?, sessionId? }` | end the session; the panel shows "Session ended · summary" |
| `reticle_session { action: "resume" }` | `{ sessionId? }` | clear a pause and continue |
| `reticle_session { action: "messages" }` | `{ sessionId? }` | drain + read pending human messages (explicit poll) |
| `reticle_session { action: "review" }` | `{ resolve?, all?, sessionId? }` | list the bugs the human flagged; resolve one once fixed |

When paused, every action tool short-circuits with the human's guidance, so the agent learns of the pause on its very next action. The agent's expected behavior: **read the guidance, adjust the plan, then call `reticle_session { action: "resume" }`** (or wait for the human to click Resume). The agent can also end the run itself with `reticle_session({ action: "end", summary })` when it's done. Either path shows the same "ended" state.

## Ask the person a question

An agent that needs a choice, a confirmation or a secret asks with `yield`. The question shows as a card next to the agent's pointer, and the answer comes back to the agent.

```js
reticle_session({
  action: 'yield',
  ask: {
    kind: 'choice',
    question: 'Which plan should the test account use?',
    options: ['Monthly', 'Yearly'],
  },
});
// → { yielded: true, mode: "ask", askId: "ask-3f2a9c1e" }
```

| `kind` | The card shows | The answer |
| --- | --- | --- |
| `text` | a text box | the text |
| `choice` | 2 to 9 options, numbered 1 to 9 | the label picked |
| `multi` | 2 to 9 options to tick | the labels picked |
| `confirm` | Allow once, Deny | `allow` or `deny` |
| `secret` | a password box, and `target`: the ref of the field to fill | only that the field was filled. The agent never sees the value |

Add `why` to say why you ask. The person can always skip. The answer arrives in `control.answers` on the next result (and as text in `control.guidance`), matched by `askId`:

```jsonc
{
  "control": {
    "answers": [{ "askId": "ask-3f2a9c1e", "value": ["Yearly"] }],
    "guidance": ["The person answered ask-3f2a9c1e: Yearly"],
  },
}
```

## The pointer tip

One line next to the agent's pointer says what happens now:

- the step while it runs: **Clicking "Save"**. Give `why` on `reticle_act` or `reticle_act_and_wait` to add a second line: **Your request ends at payment**.
- ✓ or ✗ when the step answers.
- **Agent working** while the agent decides its next step, and from one minute the time: **Agent working · 1m 20s**. Reticle sees tool calls, not thought, so it never says "Thinking".
- **❚❚ Paused. The agent waits.** while the run is paused, and **◉ Run ended** when the agent ends it.
- **✗ Agent stopped answering · 30 s** when no coding agent was connected for 30 seconds. The run does not end: the agent can connect again and go on. A note you write in the panel waits until an agent connects.

The pointer stays on screen while the tip shows. The tip leaves after 90 seconds of quiet, and at once when the agent yields.

## The run bar

When the panel is closed, the round logo grows into a bar while a run is on screen. From left to right:

- the logo, which opens the panel
- the browser the run is in, for example **Chrome**
- a dot for the state: blue while a step runs, grey while the agent works, orange when it asks you, yellow while paused, green while you have the controls
- what happens now, the same words as the pointer tip
- the step: **Step 4**, or **4 of 9** when the agent sent a plan
- **Answer** when the agent asks you a question (it takes you to the card), or **Resume agent** when you have the controls
- **Pause** or **Resume**, and **End**

The bar reads the pointer tip and the cards, so the bar and the pointer always agree.

An agent sends its plan with `reticle_intent`:

```json
{
  "tool": "reticle_intent",
  "args": {
    "action": "declare",
    "plan": ["Open checkout", "Pay with the test card", "See the receipt"]
  }
}
```

The answer says `plan: { steps, shown }`. `shown` is false when no tab could take the plan. A plan is not stored: it belongs to one run.

## Spotlight

Spotlight is one line under the pointer tip, from Reticle. It shows only when nothing else talks: after the agent worked 8 seconds with no step, or when the run ended. It never shows over an ask card or the takeover card.

It can say:

- a flow saved during the run: **Saved as flow checkout**
- how many checks failed this month: **5 failed checks this month, each one seen by your agent**. These are failed checks, not bugs: a check also fails when an agent checks unfinished work.
- that your Harness runs are near their limit
- what is new in this release, or a tip, each once

At most one line shows in a run, and three in a day. Close a line with ×, and that line does not come back.

- **Settings → Spotlight** turns every line off.
- **Settings → Sponsored lines** lets Spotlight show a sponsored line that your Reticle platform sends. It is off by default. A sponsored line always says **Sponsored**.

## When you use the page during a run

If you click or type in the page while the agent drives, a card opens at your cursor: **You are in the agent's window**, with **Pause agent** and **Keep going**. Your click still goes through.

- **Pause agent**, or going on working for 3 seconds, pauses the agent. The card says **You have the controls**. The agent is told "the person took over", and its actions wait.
- **Resume agent** gives the controls back, and the agent is told so. The agent never resumes by itself.
- **Keep going** closes the card for 2 minutes.

Input that Reticle makes for the agent never opens the card.

## Piggybacked guidance

Even without a pause, any Reticle tool result carries a `control` block when there's something to tell the agent:

```jsonc
{ since, dispatched, settled, result, control: { state: "active", guidance: ["looks good, keep going"] } }
```

`guidance` is drained (delivered once), so a hint never repeats. When the session is clean and the inbox empty, no `control` field is added: zero overhead on the happy path.

## Tell your agent to honor it

Add this to your operating prompt / `CLAUDE.md` (see the [agent cheat-sheet](agent-cheatsheet.md)):

> The human may pause you from the Reticle panel. On any `reticle_act` result with `paused: true`, stop, read `guidance`, adjust, then call `reticle_session { action: "resume" }`. Treat a `control.guidance` field on any result as a live instruction from the human.
