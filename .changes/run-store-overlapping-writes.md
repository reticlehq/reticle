### Fixed

- **`@reticlehq/server` — the last verdict of a drive could be missing from its run file.** When a tab closed while its run was still being saved, two writes of the same file overlapped. The file could then be unreadable, or hold the older version without the last verdict, so a failed check could look like a pass. The writes of one run now happen in order, and each uses its own temporary file.
