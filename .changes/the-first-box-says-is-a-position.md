### Fixed

- **`@reticlehq/server` — "the first box now says "B"" skipped the task's drag.** A task said "Drag box A onto box B and check that the first box now says "B"". "box … says" read as a field that holds "B", and "says" did not end a position phrase, so "B" was a text the page showed before the drive. The journey's end read as already shown, and the drag never ran. Now "says" ends a position phrase, and a phrase that names a position ("the first box") is a position goal, not a field.
