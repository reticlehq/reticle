### Fixed

- **A text property on a desktop or terminal element no longer says "redacted".** A `text` check with `satisfies` on an element that has only a name (the computer and terminal realms) answered `unknown` with "the text was redacted or hidden". Nothing was redacted. The verdict is still `unknown`, and now the reason tells the agent to use `contains`, which matches the name.
