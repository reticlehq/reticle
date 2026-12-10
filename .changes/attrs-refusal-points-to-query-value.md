### Fixed

- **`@reticlehq/core` — the `attrs` refusal told the agent to use a predicate that does not exist.** When `attrs` got a `name=value` string, the refusal said to assert the value with an `element` predicate that carries `value`. That shape does not parse. The refusal now points to `query.value` and gives an example that parses: `{"kind":"element","query":{"role":"textbox","name":"...","value":"..."}}`. The example names the control, so it does not match every textbox on the page.
