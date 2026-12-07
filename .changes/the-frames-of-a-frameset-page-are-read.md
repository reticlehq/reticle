### Fixed

- **`@reticlehq/browser` — a frameset page read as empty.** A page built from `<frameset>` and `<frame>` holds its text in the frames' documents, and only an `<iframe>` was read as a frame. The snapshot was empty, `query` found nothing, and a task such as "check that the middle frame says MIDDLE" could not be proved. Now a same-origin `<frame>` is read like a same-origin `<iframe>`: the snapshot shows its content, `query` reaches it, and its changes are observed.
