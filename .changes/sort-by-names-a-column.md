### Fixed

- **`@reticlehq/server` — a sort task stopped before it sorted.** In `Sort the first table by "Last Name" and check that the first row is "Bach"`, the column name was read as the task's end. The header shows on the page from the start, so the Harness took the task as already there and stopped. Now a quote after "sort … by" names a column to click, not a text to find, like a quote after "click".
