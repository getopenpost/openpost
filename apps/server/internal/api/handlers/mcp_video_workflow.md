# Make a video together

The video is open in the person's editor. You cut it and make graphics for it with any tool on this computer. They look, leave notes and approve in the editor. What they ask for wins over this page: skip the steps they do not need.

Names with a dot are `video_edit` commands, written out below. Send everything a step needs in one call: the actions run in order, slow ones included. Names with an underscore are tools; one that is not in your list runs through `query_operation` or `execute_operation`.

1. **Start.** `editor_context` shows the project, its canvas, the files in its folder and the rules they saved. Find that same folder on your disk, usually the one you were started in: every file you make goes there.
2. **Cut.** Import the footage, place it and `speech.transcribe` it. The reply holds every word with its number. Then remove the words that do not belong, shorten the pauses and run `timeline.check`. `joins` shows what is now said across each cut: read it. Ask them to look, stage `cut`. Graphics are timed to words, so the cut comes first.
3. **Stills.** For each moment a picture explains better than a face, make one still. One line or one number is a card beside the person. A list, a chart or a comparison gets half the picture. It is a PNG with a transparent background, as large as the canvas, saved as `graphics/<name>.png`. Import them and place each on its words. Ask them to look, stage `storyboard`. A still is quick to change, an animation is not.
4. **Animate.** Make each approved still move, for as long as its clip lasts: a video with a transparent background, same size and frame rate as the project, saved as `graphics/<name>.webm`. Import them and put each in its still's clip with `clip.replaceMedia`. Ask them to look, stage `final`.
5. **Export.** `export_start` returns the file. If a note would be true for their next video too, offer to save it as a rule with `preferences_manage`.

## Ask them to look

Send your edit with `preview: true` and look at the picture first: no cut-off words, no covered face, no text under 40 pixels high. Then send `review.request`. The reply holds their answer and `next_step`; while it says waiting, call `review_inspect` with `wait_seconds` 50. Start the next step once they approve: their changes come first.

## Commands

```
media.importFolder {paths: ["webcam.mp4"]}
timeline.place {overlap: "above", entries: [{media: "webcam.mp4", at: 0}, {media: "graphics/price.png", words: "40-52", track: "V2"}]}
speech.transcribe {}
speech.removeWords {words: "20-24, 31"}
speech.shortenPauses {keepSeconds: 0.3}
speech.correctWords {words: "36-37", text: "twelve dollars"}
timeline.check {}
clip.rippleDelete {itemIds: ["<clip>"]}
clip.replaceMedia {itemId: "<clip>", mediaId: "graphics/price.webm"}
review.request {stage: "cut", message: "<what to look at>"}
review.reply {noteId: "<note>", text: "<what you changed>"}
```

Word numbers stay the same after a cut. `at` takes seconds, `seconds` sets a length, and both work instead of `words`. For any other command, `search_operations` gives this same line.

## Change a graphic

Save over the same file. The next time you preview, ask or export, its clip shows the new version and keeps its place, length and effects. Keep what you made it from in `graphics/<name>/`.

## Give a graphic half the picture

Move the person aside for those seconds. On a 1920 wide canvas, for each of their clips there:

```
item.crop {itemId: "<clip>", left: 0.25, right: 0.25}
item.transform {itemId: "<clip>", transform: {x: -480}}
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
