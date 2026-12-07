### Fixed

- **`@reticlehq/server` — a value the task says a field holds is checked as the field's value.** A task said "type 42 into the number field and check that the field holds "42"". A field's value is in no text on the page, so the text check could not find it and the goal stayed undecided, and the hunt for its word left the field. Now a quote after "the field holds", "the search box shows" and the like is graded by an element check on the field's value, and it is not hunted by its word. A value the field held before the drive proves nothing.
