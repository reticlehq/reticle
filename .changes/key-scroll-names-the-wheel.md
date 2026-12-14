### Fixed

- **`@reticlehq/computer` — a scroll that moved nothing gave no way forward.** In an app whose content scrolls in a box of a web view (the settings of Reticle Desktop), the tree has no scroll bar. The scroll fell back to a key, the key went to the window, and the answer said only `scrolled: false`. An agent did not know that the real wheel scrolls such a box. Now a key scroll that moved nothing says, in `next`, to scroll with `foreground: true` and a ref of an element in that box.
