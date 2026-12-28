# Make a video together

The video is open in the person's editor. You cut it and make graphics for it with any tool on this computer. They look, leave notes and approve in the editor. What they ask for wins over this page: skip the steps they do not need.

Names with a dot are `video_edit` commands. Names with an underscore are tools; one that is not in your list runs through `query_operation` or `execute_operation`.

1. **Start.** `editor_context` shows the project and its canvas size. `media.listFolder` lists its folder. Find that same folder on your disk, usually the one you were started in: every file you make goes there. `preferences_get` holds the rules they saved.
2. **Cut.** Import and place the footage, `speech.transcribe` it, read the words with `transcript_inspect` and remove what does not belong with `speech.removeWords`. Close the gaps with `speech.shortenPauses`, then run `timeline.check`. Ask them to look, stage `cut`. Graphics are timed to words, so the cut comes first.
3. **Stills.** For each moment a picture explains better than a face, make one still: a card beside the person, or half the picture for a list, a chart or a comparison. It is a PNG with a transparent background, as large as the canvas, saved as `graphics/<name>.png`. Import them and place each at its word. Ask them to look, stage `storyboard`. A still is quick to change, an animation is not.
4. **Animate.** Make each approved still move, for as long as its clip lasts: a video with a transparent background, same size and frame rate as the project, saved as `graphics/<name>.webm`. Import them, then `clip.replaceMedia` puts each in its still's clip, all in one call. Ask them to look, stage `final`.
5. **Export.** `export_start`, then `export_status` with `wait_seconds`. If a note would be true for their next video too, offer to save it as a rule with `preferences_manage`.

## Ask them to look

Check it yourself first: `preview_storyboard` around every graphic. Look for cut-off words, a covered face and text too small for a phone. Then `review.request`, and `review_inspect` with `wait_seconds` 50 until they answer. Its `next_step` says what to do. Start the next step once they approve: their changes come first.

## Change a graphic

Save over the same file. The next time you preview, ask or export, its clip shows the new version and keeps its place, length and effects. Keep what you made it from in `graphics/<name>/`.

## Place a graphic

Import first, in its own call:

```json
{ "actions": [{ "kind": "media.importFolder", "args": { "paths": ["graphics/price.png"] } }] }
{ "actions": [{ "kind": "timeline.place", "args": { "overlap": "above", "entries": [{ "media": "graphics/price.png", "at": 12.4, "seconds": 4, "track": "V2" }] } }] }
```

To give a graphic half the picture, move the person aside for those seconds. On a 1920 wide canvas, for each of their clips there:

```json
{
  "actions": [
    { "kind": "item.crop", "args": { "itemId": "<clip>", "left": 0.25, "right": 0.25 } },
    { "kind": "item.transform", "args": { "itemId": "<clip>", "transform": { "x": -480 } } }
  ]
}
```

Draw the other half in the graphic, background included.

To show a graphic only inside a shape, put `shape.add` on the track above it, then `mask.set` with `appliesTo` `next_layer`.

## More versions

Another opening, or a vertical cut: `sequence.duplicate` the finished video and change only that. Each copy has its own notes and approvals. To post one, export it with `destination` `workspace_media` and give the `media_id` to `create_post`.

## Tools for graphics

Use the one they have or like. Anything that writes a transparent WebM (VP9) or MOV (ProRes 4444) works, even where the tool says video editors cannot read it.

- HyperFrames: `npx hyperframes render --format webm --output ../price.webm`
- Remotion: `npx remotion render <entry> <id> ../price.webm --codec=vp9 --pixel-format=yuva420p --image-format=png`
- Numbered PNG frames from anything else: `ffmpeg -framerate 30 -i %04d.png -c:v libvpx-vp9 -pix_fmt yuva420p ../price.webm`

For plain titles and captions use the editor's own `text.add` and `captions.enable`: the person can change those words by hand.
