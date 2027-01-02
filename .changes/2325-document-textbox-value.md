### Fixed

- **Predicate tool text and docs now show how to check a text box value with `query.value`.** `reticle_assert`, `reticle_wait_for`, the compact MCP predicate hint, `reticle_tools` grammar output, `SKILL.md`, `docs/predicates.mdx`, and `docs/usage.md` now explain that `query.value` (without `by`) checks the exact trimmed value of a field (`""` asserts empty), with a textbox example. Closes [#2325](https://github.com/reticlehq/reticle/issues/2325).
