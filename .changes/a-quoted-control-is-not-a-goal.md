### Fixed

- **`@reticlehq/server` — the Harness graded a button it was told to click as a goal.** A task said `click "Click for JS Confirm"` and then quoted the text to check. The button's name was on the page before the drive started, so it read "already true", and the run was not proved. Now a quoted name after click, press, tap, select or choose is a control, not a goal, when another quote names the end. When no other quote names the end, the control stays the goal.
