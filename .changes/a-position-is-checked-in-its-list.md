### Fixed

- **`@reticlehq/server` — a goal that names a position is checked in its list.** A task said "check that the first product is "Sauce Labs Onesie"", and the run passed as soon as the name was on the page, wherever the product stood. Now a goal such as "the first row ... is "Bach"" is checked against the first (or last) item of the list that holds the text, read from the page. Another item there is a `no` that names it. A position that held before the drive proves nothing. Where no list holds the text, the goal is not proved and says why.
