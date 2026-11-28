### Changed

- Video Editor inspector values share one control row: drag the label or the field to scrub (Shift for bigger steps, Alt for finer ones), type and press Enter, or press Esc to cancel. Units sit inside the field, numbers follow your language's decimal separator, and a reset arrow appears only when a value differs from its default.
- Video Editor inspector sections remember whether they are open on this device.
- The Video Editor timeline, keyframe editor, value graph and easing editor follow the light and dark theme.
- Video Editor messages appear bottom right above the inspector instead of over the timeline, and errors explain what went wrong in plain language instead of technical text.

### Fixed

- Dragging an audio effect slider in the Video Editor creates one undo step and saves the change, instead of one undo step per mouse movement.
- The keyframe segment easing menu opens fully instead of being cut off inside the timeline.
- A Workspace video that cannot be added to a new Video Editor project shows the problem in the Media panel instead of pushing the editor down.
