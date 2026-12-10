### Fixed

- **`@reticlehq/engine` — the `outcome_pending` reason did not say how to get past a 202.** One `202 Accepted` kept later `reticle_assert` calls at `unknown`, and the reason only said to re-check once the call reconciled. It now names `since` (a cursor taken after the response) and `background` in `.reticle.json` for endpoints the app calls on its own, and says when the predicate itself passed. Refs [#1657](https://github.com/reticlehq/reticle/issues/1657).
