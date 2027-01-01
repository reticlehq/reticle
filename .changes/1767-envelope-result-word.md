### Fixed

- **A healthy write was graded `no` when the answer had a `status` of its own.** A request that set `status: "suspended"` and got `{ "status": "success", "message": "updated" }` was reported as `write-field-ignored`, although `success` describes the call and not the stored field. A result word (`success`, `ok`, `error`, `failed`) next to `message` or `data` is no longer compared with the request. The same word in a plain record, or a different value inside the returned record, is still reported. Closes [#1767](https://github.com/reticlehq/reticle/issues/1767).
