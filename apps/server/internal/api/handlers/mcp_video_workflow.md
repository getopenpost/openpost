# Make a video together

The video is open in the person's editor. The editor does the basic work: transcribing, cutting, pauses, voice, checking and export. Do not use other programs or your own scripts for those. Graphics come from any tool the person likes, as files. They look, leave notes and approve there. What they ask for wins over this page: skip the steps they do not need.

Names with a dot are `video_edit` commands, written out below. Send everything a step needs in one call: the actions run in order, slow ones included. Names with an underscore are tools; one that is not in your list runs through `query_operation` or `execute_operation`.

1. **Start.** `editor_context` shows the project, its canvas, the files in its folder and the rules they saved. Find that same folder on your disk, usually the one you were started in: every file you make goes there.
2. **Cut.** Import the footage, place it and `speech.transcribe` it, naming the language. Every word gets a number. `speech.suggestCleanup` shows sentences they said more than once: every take, which stays and why. The last complete one is usually right. One `speech.cleanup` then cuts all that is sure, pauses included, and the takes you name in `remove`. Read what is left with `transcript_inspect` and remove what does not belong. `joins` shows what is now said across each cut. Then run `timeline.check` and `speech.checkCuts`, which listens to the result and names words a cut damaged.
3. **Sound.** Enhance the voice, add a pause after an idea that needs a moment, then run `audio.checkMix` and send the fixes it returns. Ask them to look, stage `cut`. Graphics are timed to words, so this comes first.
4. **Stills.** For each moment a picture explains better than a face, make one still. One line or one number is a card beside the person. A list, a chart or a comparison gets half the picture. It is a PNG with a transparent background, as large as the canvas, saved as `graphics/<name>.png`. Import them and place each on its words. Ask them to look, stage `storyboard`. A still is quick to change, an animation is not.
5. **Animate.** Make each approved still move, for as long as its clip lasts: a video with a transparent background, same size and frame rate as the project, saved as `graphics/<name>.webm`. Import them and put each in its still's clip with `clip.replaceMedia`. Ask them to look, stage `final`.
6. **Export.** `export_start` returns the file. If a note would be true for their next video too, offer to save it as a rule with `preferences_manage`.

## Ask them to look

Send your edit with `preview: true` and look at the picture first: no cut-off words, no covered face, no text under 40 pixels high. Then send `review.request`. While the reply says waiting, call `review_inspect` with `wait_seconds` 50. Start the next step once they approve: their changes come first.

## Commands

```
media.importFolder {paths: ["webcam.mp4"]}
timeline.place {overlap: "above", entries: [{media: "webcam.mp4", at: 0}, {media: "graphics/price.png", words: "40-52", track: "V2"}]}
speech.transcribe {language: "pt"}
speech.suggestCleanup {}
speech.cleanup {remove: "20-24, 90-97", keep: "50-58", pauseKeepSeconds: 0.45}
speech.removeWords {words: "20-24, 31"}
speech.correctWords {words: "36-37", text: "twelve dollars"}
timeline.check {}
speech.checkCuts {}
audio.enhanceVoice {scope: "timeline", enabled: true}
speech.addPauses {pauses: [{afterWord: 60, seconds: 1}]}
audio.checkMix {}
clip.rippleDelete {itemIds: ["<clip>"]}
clip.replaceMedia {itemId: "<clip>", mediaId: "graphics/price.webm"}
review.request {stage: "cut", message: "<what to look at>"}
review.reply {noteId: "<note>", text: "<what you changed>"}
```

Word numbers stay the same after a cut. `at` takes seconds instead of `words`. For any other command, `search_operations` gives this same line.

## Graphics

Save over the same file to change one: its clip keeps its place, length and effects. Any tool works that writes a transparent WebM (VP9) or MOV (ProRes 4444):

- HyperFrames: `npx hyperframes render --format webm --output ../price.webm`
- Remotion: `npx remotion render <entry> <id> ../price.webm --codec=vp9 --pixel-format=yuva420p --image-format=png`
- Numbered PNG frames: `ffmpeg -framerate 30 -i %04d.png -c:v libvpx-vp9 -pix_fmt yuva420p ../price.webm`

For plain titles and captions use `text.add` and `captions.enable`: the person can change those words by hand.

To give a graphic half of a 1920 wide picture, move the person aside in their clips there and draw the other half, background included:

```
item.crop {itemId: "<clip>", left: 0.25, right: 0.25}
item.transform {itemId: "<clip>", transform: {x: -480}}
```

To show a graphic only inside a shape, put `shape.add` on the track above it, then `mask.set` with `appliesTo` `next_layer`.

## More versions

`sequence.duplicate` the finished video and change only what differs. To post one, export it with `destination` `workspace_media` and give the `media_id` to `create_post`.
