### Added

- Image Editor canvas right-click menu with cut, copy, paste, duplicate, group, arrange, align, hide, lock, fill page, remove background and delete. The Layers list uses the same menu, and the Layer menu gains Bring to front ⇧⌘], Bring forward ⌘], Send backward ⌘[, Send to back ⇧⌘[, Hide ⇧⌘H and Lock ⇧⌘L.
- An align and distribute row sits at the top of Properties for any selection. One layer aligns to the page; several align to each other.
- Fill page makes a selected image cover the whole page. The first large photo added to an empty page fills it, small images such as logos arrive at a quarter of the page width, and new images use Cover so resizing never distorts them.
- The color picker shows the colors already used in the design and the workspace brand colors. New shapes start in the first brand color.

### Changed

- The Text tool places text where you click and opens it for typing with the placeholder selected, so typing replaces it. Text is white over dark pixels. Tool shortcuts stay off while you type, Enter edits the selected text, and text layers are named after their first words until you rename them.
- Image Editor icon buttons show tooltips with their shortcuts. More actions appears only below desktop width, where the menubar is hidden, and Send feedback moves into Help.
- The Image Editor mirrors its panels and menus in right-to-left languages; the canvas stays left-to-right.
- Help lists only commands that have a shortcut, grouped by menu. The View menu item is now "Properties panel".
- Background removal shows its progress over the canvas instead of pushing it down, and ends with a toast that offers Undo.

### Fixed

- The pointer position readout no longer sits under the zoom control.
- The Color workspace tabs no longer clip or wrap, and Layers keeps four rows in Color mode.
- The dark-mode pasteboard is dark gray instead of black.
- Edit menus list Cut before Copy.
- Clicking the canvas takes focus back from header buttons, so Space pans instead of reopening a menu.
