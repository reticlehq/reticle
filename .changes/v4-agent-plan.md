### Added

- **`@reticlehq/server` — `plan` on `reticle_intent`.** With `{ action: "declare", plan: ["Open checkout", "Pay", "See the receipt"] }`, the agent sends the steps it plans. The run bar then shows "2 of 3", not "Step 2". The answer says `plan: { steps, shown }`. `shown` is false when no tab could take the plan. The plan is not stored, because it belongs to one run.
- **`@reticlehq/core` — the `agent.plan` command** (bridge → page HUD), `AgentPlanSchema`.
