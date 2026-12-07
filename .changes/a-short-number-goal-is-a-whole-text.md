### Fixed

- **`@reticlehq/server` — a short number goal passed on any text with that digit.** A task said "add the Sauce Labs Onesie to the cart, and check that the cart badge shows "2"". With one item in the cart the check passed: "2" is part of "$29.99" on the same page, and a text search finds a part of a text. Now a goal that is a number of one to three digits is found only where a text is that number alone, and the page before the drive is read the same way.
