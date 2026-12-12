### Fixed

- **`@reticlehq/browser` — a double-click missed the label inside its target.** A ref often names a list item whose label holds the listener: TodoMVC opens a todo's edit field on a double-click of its label. The double-click went to the list item, so the label's listener never ran and the todo could not be edited. Now a double-click goes to the element under the pointer when that element is inside the target, as a person's double-click does. It still bubbles to the target's own listeners, and a point outside the target keeps the target.
