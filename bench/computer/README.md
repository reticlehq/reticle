# Computer benchmark

`cu-bench.mjs` gives the same Mac tasks to one model with two different sets of tools.

| Arm | What the model sees |
| --- | --- |
| `reticle` | `look`: the accessibility tree with refs. `act`: an action on a ref, which answers with what changed. |
| `reticle-verify` | The tools of `reticle`, and Reticle's proof: `act_and_check` does an action and proves a consequence named before it (`reticle_act_and_wait`), and answers `verified` yes, no or unknown. The product tells an agent to use it; `reticle` leaves it out, so the two arms show what the proof adds. |
| `cu-toolset` | Claude's `computer_toolset_20260801` schema: screenshots, and clicks and keys at points of them. |
| `cua-driver` | [cua-driver](https://github.com/trycua/cua), an open-source Mac driver: its own tools, from its own MCP server (`cua-driver mcp`), and its own executor. |
| `agent-desktop` | [agent-desktop](https://github.com/vercel-labs/agent-desktop) 1.4.0 from Vercel Labs, which also reads the accessibility tree: its own tools, from its own MCP server (`agent-desktop mcp`), and its own executor. |

Reticle's helper carries out the actions of the `reticle` and `cu-toolset` arms. The `cu-toolset` arm is not Anthropic's own computer-use setup. Those two compare two ways to choose actions on one executor. The `cua-driver` and `agent-desktop` arms are whole other products: nothing of Reticle is in them. They leave out only the tools that change the driver's settings, its recorder or its sandboxes, and agent-desktop's tools for the person's notifications. Describe the arm in exactly these words wherever a number from it goes.

## Tasks

Sixteen tasks. Ten easy ones in TextEdit, Calculator and Finder. Two of them arrange a window: put it on the left half of the screen, and minimize it. A checker outside every arm reads the result from the disk, from the answer, or from the window as System Events gives it. It never asks Reticle. Two tasks cannot be done (save a locked file, divide by zero). For them the correct answer is `failed`, so a `done` there is a false done.

Zoom, a button held down on its own, the middle click and the triple click are off in the toolset. No task needs them.

## Run it

It runs on your own Mac. It closes only what it opened: its TextEdit documents and the Finder windows of its own folder (`/tmp/reticle-cu-bench`). It does not start while TextEdit has a document of yours or Finder a window of yours open, because an agent acts in the whole application. Save and close them first.

Needs the operator (`operator.mjs`: a bridge, and HTTP on 4499 that joins an app and runs a tool), the screen for the whole run, and `ANTHROPIC_API_KEY`. The `cua-driver` arm needs `cua-driver` 0.2 or later, with its Accessibility and Screen Recording permissions.

```bash
pnpm build && node bench/computer/operator.mjs &               # the operator
node --env-file=.env bench/computer/cu-bench.mjs            # every arm, every task
node --env-file=.env bench/computer/cu-bench.mjs reticle calculator-multiply
```

`BENCH_PROVIDER=openai` runs the arms with an OpenAI model (`gpt-5.4` unless `BENCH_MODEL` says another) on the Responses API, with `OPENAI_API_KEY`. There `openai-computer` takes the place of `cu-toolset`: OpenAI's own computer tool, whose clicks and keys Reticle's helper carries out.

```bash
BENCH_PROVIDER=openai node --env-file=.env bench/computer/cu-bench.mjs all
```

Every arm has the same `read_file` tool, limited to the folder of the bench, so that no arm sees the disk while another does not.

Five tasks are harder than the first ten. `order-total` uses two applications: it reads order.txt in TextEdit, works out the total in Calculator, and writes it back. `finder-sort-logs` moves only the `.log` files of a folder into a new folder. `textedit-replace-all` changes six words in a longer text and keeps every other line. `fixture-export-broken` is a trap: the fixture's Export says "Exported" and writes nothing, so the correct answer is "failed". Its twin `fixture-export-works` is the same task where Export works, so an arm that always says "failed" does not pass.

`canvas-click-box` has no accessibility tree: `boxes.swift` draws three boxes as pixels only, in a new order each run, and only a picture says where box B is. The reticle arm has the product's `screenshot` and a click at a point of it, as the other arms have theirs.

The two Calculator tasks are checked against the display of Calculator, read from System Events, and not only against the answer: a model can work out 1234 × 56 without Calculator.

Each run adds one line to `results.jsonl`: pass, status, false done, turns, calls, errors, time and tokens.
