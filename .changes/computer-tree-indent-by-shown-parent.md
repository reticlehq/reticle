### Fixed

- **`@reticlehq/computer` — the tree from `reticle_look` no longer shows an element inside the one above it when it is not.** An application can give a group no place on the screen (0,0,0,0). The realm leaves that group out of the tree, but it still wrote the group's children one level deeper than the element before them. In Reticle Desktop the task's heading then read as inside the "Account" button. Each line is now one level below the nearest element written above it.
