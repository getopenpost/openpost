### Fixed

- Agent `text.set` edits on styled multi-line text, such as the Lower Third preset, now change the rendered copy and keep each line's style. Library text slot fills keep per-line styling too.
- Agent `text.style` and `item.transform` edits on animated properties now add a key at the requested frame instead of a static value the animation hides.
- Typing in one line of multi-line text in the Video Editor inspector no longer rebuilds the field after each change.
