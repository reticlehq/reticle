### Fixed

- **`@reticlehq/engine` — a click whose declared text appeared could come back `unknown` on a slow machine.** The click wrote to another host, which does not count as a request. The text then appeared one frame after the dispatch, which is after the mutation window. The verdict said "the action had no effect", and the because-text blamed the page's own churn. A declared text or element that held, and was not there before the click, now counts as an effect of the click, as a declared route already did. Text that was already there still proves nothing.
