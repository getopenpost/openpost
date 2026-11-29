### Fixed

- Video Editor shortcuts keep working after you click a button, slider, tab or the ruler. A focused control keeps only its own keys (Enter and Space when you reached it with the keyboard, arrows on sliders and tabs), and open menus and dialogs keep theirs. Shift+Arrow on a focused trim edge now trims ten frames instead of moving the clip on the canvas.
- Opening a Video Editor dialog closes any other one, so a late-loading dialog never appears under the Export dialog. The shortcut and settings dialogs load ahead of time.
- The Video Editor status chip always shows the save state first (Unsaved changes, Saving…, Saved) with background work beside it, names the first task instead of "2 background tasks", and no longer shows "0%" before a task reports progress. Its popover shows when the project was last saved and links to version history. Closing or reloading the tab warns while changes are not stored, and hiding the page saves at once.
