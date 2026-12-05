### Fixed

- **A `localStorage.setItem` of a number or a boolean gave no `storage.change` event.** Apps often write `setItem('count', 1)`, and the browser stores `'1'`. The observer redacted the raw value, which threw, so the write was not reported. A rewrite of the same number was also never a no-op, because `'1'` is not `1`. The observer now compares and reports the stored string. Also, `removeItem` of a key that was not set no longer gives a removal event.
