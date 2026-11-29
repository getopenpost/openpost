### Added

- Apply brand in the Image Editor recolors and re-fonts every page of a design from the workspace brand kit in one step that Undo reverses, mapping template backgrounds, accents and text to brand colors and headline and body text to brand text styles.
- Brand kits keep logos. The Image Editor Add panel has a Brand section to apply the brand, place a logo or add text in a brand text style, and links to Settings > Brand.
- Page background has Apply to all pages.
- File > Resize into copies creates one new design per chosen social format, laid out with Fit or Fill, and leaves the original unchanged.

### Fixed

- Color pickers accept hex values typed or pasted without `#` and `rgb()` values, and mark an unreadable value instead of silently reverting it. New brand colors start with distinct hues instead of the same orange.
- Exporting to Media now confirms with a toast that opens Media or starts a new post with the exported pages in order.
- The Image Editor export dialog names the outcome (page count, files, dimensions and a readable file size), previews every page, hides Quality for PNG and GIF, explains why GIF is unavailable, keeps its footer visible while the body scrolls, and shows the resume note only after an export stops. Animated designs open on GIF, and export can start while the preview is still rendering.
- Selected radio buttons show a visible dot in the calm theme.
- Settings > Brand has a Brand kit heading, confirms saves with a toast, aligns color rows and uses upload buttons instead of raw file inputs.
- Returning to a post from the Image Editor no longer raises "This draft changed elsewhere" when the editor was opened right after typing.
- The editor Assistant says why it is unavailable (plan, server setup, edit access or connection) and offers View plans or Retry. AI images explain the missing setup without naming a provider and no longer cover the zoom controls.
- The Image Editor Color tabs read Adjust, Curves, Wheels and Scopes without clipping, the wheels are labeled Shadows, Midtones, Highlights and Overall, and adjustment labels such as Temperature fit.
- Image Editor design cards look the same for workspace and browser-only designs and show page count and last edit date, load behind skeleton cards and fit two per row on phones. Starting a design from a post lists your existing designs so one can be attached, and the media picker action reads Design an image.
- In Arabic, sliders outside editor canvases fill from the right, and percentages such as background opacity and export quality use the locale's percent format.
