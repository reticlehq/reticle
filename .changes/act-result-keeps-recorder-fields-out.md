### Changed

- **`@reticlehq/server` — an act result no longer shows the agent the recorder's component position.** Since #2092, a click on one item of a list returned `componentNth` and `componentOf`, the element's position among the elements of its component anchor. The flow recorder needs them, so that a replay acts on the same item. An agent never sends them back, and they cost about 20 tokens on every act. The agent's copy now leaves them out. The recorder still reads the full result, so saved flows keep the position and replay on the same item. (#2815)
