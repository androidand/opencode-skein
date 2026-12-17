# Design

A used model now has two rows with the same value: the shortcut and the row in its provider's group.

- `DialogSelect` tracks the highlighted row by position, so arrow keys and Enter act on the row they are on.
- Lookups by value (the current model, when the dialog opens) take the first match, which is the shortcut at the
  top. That is where the dialog opened before this change.
- The current-model dot appears on both rows.
- Favorites and Recent are only built when the search is empty, so search results contain no duplicates.

The alternative was to keep hiding the models and add a note such as "2 more under Recent" to the group header. It
still makes the reader assemble the list from two places, so it was not chosen.
