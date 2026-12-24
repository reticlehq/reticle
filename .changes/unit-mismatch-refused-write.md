### Fixed

- **`@reticlehq/engine` — the money unit check said "the server accepted it" about a request that the server refused.** An amount sent back at the wrong scale was reported as a contradiction also when the answer was a 4xx or 5xx, or when no answer came. The check now reads only calls that succeeded. A refusal that repeats the wrong amount no longer replaces the amount that the API stated, so the check still finds the next request that the server accepts.
