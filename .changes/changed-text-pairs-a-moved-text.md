### Fixed

- **`@reticlehq/computer` — `changedText` names a text that moved as it changed.** Calculator's display is right-aligned, so each digit moved the text, and a key press reported only a button's new label, not the new number. A text that went and came under the same parent, the only one of its role there, is now paired: `text: "23" → "231"`. With two or more, nothing is paired, so no wrong before and after is reported.
