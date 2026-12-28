### Fixed

- **`@reticlehq/server` — the gate failed on a flow with a bad name and said only `flow_invalid_name`.** The gate still blocks on a flow file that it cannot read, so that a deleted flow cannot turn it green. The message now gives the allowed form of a flow name and tells you to rename or delete the file. (#2784)
