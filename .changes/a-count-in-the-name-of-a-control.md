### Fixed

- **`@reticlehq/server` — a short number in the name of a control was not found.** Since 4.2.0 a goal of one to three digits is found only where a text is that number alone, so "2" is not found in "$29.99". Saucedemo now names its cart button "Cart, 1 items", so "check that the cart badge shows "1"" was never found, and the hunt for it opened the site's login page, which empties the cart. Now such a number is also found as a word of its own in a name that holds a word the task put before it ("cart"). "1 review" and "$29.99" still do not match it.
