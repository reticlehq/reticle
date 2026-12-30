### Added

- **`@reticlehq/computer` — an act result names the text it changed.** The computer realm's act result said only how many elements changed (`domMutatedWithin`). An agent that pressed the wrong key could not see it: in Calculator, a model pressed "8" six times for "9" and never saw the display read `23×18`. The effect now carries `changedText`, one `role: "before" → "after"` line for each text or value the action changed (at most 5, with `changedTextMore` counting the rest). Changes in a place that changes by itself, such as a clock, are left out. (#2846)
