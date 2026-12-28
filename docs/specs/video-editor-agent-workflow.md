# Video Editor with your own agent

Status: approved on 2026-12-27. All four parts are built. A test on a real recording is still to do.

**Your agent makes it. OpenPost is where you see it, steer it and ship it.**

Coding agents with a shell and tools such as HyperFrames, Remotion or Bloodshot make better motion graphics than anything we could bundle, and a new tool appears every few weeks. OpenPost should not compete with them. It should be the best place to put their work over real footage, review it, fix it by hand and publish it.

## The experience

1. You drop in a webcam recording, and the agent cuts it.
2. The agent places still images of the planned graphics over your video, on the real timeline.
3. You leave notes while watching: "bigger", "not over my face".
4. The agent animates what you approved, using any tool. Changes appear in place.
5. You nudge anything by hand, then export straight to a post.

## The plan

### 1. Make the loop work

- **Refresh in place.** When a file is rendered again, the clip shows the new version and keeps its position, trims, masks, effects and keyframes. There is no refresh command: the editor looks for files saved again before an agent previews, asks or exports, and when the person comes back to the window.
- **Swap a still for a video.** Replacing media keeps the clip's place, even when the kind of media changes.
- **One folder per graphic.** The source sits beside its render, so the agent can find and change it later.
- **One graphic per clip.** A change renders a few seconds again, never the whole video.
- **One page for any tool.** Agents read it from OpenPost when they connect, so there is nothing to install and it always matches the editor. Five steps: start, cut, stills, animate, export. If a fresh agent gets lost, cut or fix the page before adding to it.

Done when an agent can place a graphic over a webcam clip, change it three times, and never lose a manual edit.

### 2. Make reviewing great

This is what sets OpenPost apart.

- **Notes** at a moment, on a spot or on a circled part of the picture. A note follows its moment when the cut changes.
- **Answers.** The agent reads all open notes, replies to each and marks it done.
- **Approval** of the cut, then the storyboard, then the final. The agent does not animate before the storyboard is approved.
- **A second look.** A fresh agent checks the frames for cut-off or covered text before you see them.
- **Lessons kept.** After the final approval, the agent reads the notes again and offers the lasting ones as saved rules, so the next video starts better.

Done when you can review a whole video without typing in the terminal, except to say "go".

### 3. Better layering

- Agents can set masks and blend modes.
- A mask can apply to one layer.
- Transparent overlays export faster and play smoothly. Three full-screen ones at once play in real time and in sync, dropping about 15% of frames on a computer without graphics acceleration.

Done when a masked graphic sits over a webcam without cutting into it, and overlays no longer dominate export time.

### 4. Make the next video easier

- Save a finished look as a template.
- Make versions with different hooks from one edit.
- Send each version to a post.

## The test

A Claude Code that had never seen OpenPost got a 45 second recording with two mistakes in it and one sentence of instructions. It ran three times with the editor and once without: plain Claude Code with HyperFrames and a shell. The recording was a drawn face with a generated voice, so a real webcam video is still worth testing.

|                                         | Plain Claude Code | First run with OpenPost | Last run with OpenPost |
| --------------------------------------- | ----------------- | ----------------------- | ---------------------- |
| First full video, with reviews          | 7 min, no reviews | 18 min                  | 12 min                 |
| Cost                                    | $0.45             | $1.25                   | $1.35                  |
| One change, from asking to seeing it    | 65 s              | not measured            | 22 s in the second run |
| Fixing something by hand without asking | Not possible      | Yes                     | Yes                    |

- **Plain Claude Code won the first round.** It was faster, closed the pauses better and moved the speaker aside for a big panel, while ours put small cards beside a face that never moved.
- **What we changed.** The page now shows how to give a graphic half the picture. Words end where the voice ends, so pauses can be found. Waiting for slow work no longer means guessing. After that the two videos looked equally good.
- **Where OpenPost is ahead.** A change renders one graphic again instead of the whole video, and the gap grows with the length of the video. The stills caught a wrong price before anything was animated. (That fix took three minutes instead of seconds, because the agent chose to check the whole transcript again.)
- **Where it is still behind.** A short video made in one go is cheaper and faster without an editor. Someone who trusts the first result does not need the reviews, and can say so.

## What we will not build

- Our own motion engine, or a bundled one.
- A plugin or adapter for each tool.
- More built-in motion effects.
- Recolored copies meant to get past duplicate-content filters.

## What can wait

- **Track mattes.** A transparent cutout of the person on the top layer already puts graphics behind them.
- **A single "brief" command.** Agents can already read word timings and frames.
- **Stored render commands.** The folder per graphic covers this.
- **Live HTML inside the editor.** Running agent-written code safely in the app is its own project.
- **Working without an open tab.** Valuable, but much bigger than the rest.

## Limits to accept

- This is for people who use a coding agent. For everyone else, the built-in Assistant keeps doing cuts, captions and templates.
- It starts with projects stored on the device, in Chromium browsers, with the editor tab visible.

## What we knew at the start

This is the editor before this work.

| Area                 | Finding                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Transparent overlays | WebM (VP9) and MOV (ProRes 4444) kept their transparency over another clip through the real export. Real renders from HyperFrames 0.10.79 and Remotion 4.0.551 did too.        |
| Export speed         | For 5 seconds of 1080p, a simple title took 3.2 s, a full-frame transparent WebM 9.1 s and a MOV 10.3 s. One run in headless Chromium.                                         |
| Rendering again      | Importing the same file returns the existing media without reading it again (`findImportedMediaId` in `media/folder-media.ts`). A changed file is treated as a source problem. |
| Replacing media      | `clip.replaceMedia` accepts only the same kind of media.                                                                                                                       |
| Notes                | None. Timeline markers hold a label of up to 200 characters and export as chapters.                                                                                            |
| Masks and blending   | People can set both. Agents can read them but have no command to change them. A mask affects every track below it (`shapes/masks.ts`).                                         |
| Folder import        | Skips `.lottie` files.                                                                                                                                                         |

## Motion tools

Every tool here except fframes documents transparent output. OpenPost only needs the file.

| Tool        | Transparent output | License                                  |
| ----------- | ------------------ | ---------------------------------------- |
| HyperFrames | WebM, MOV          | Apache 2.0                               |
| Remotion    | WebM               | Free for companies of up to 3 employees  |
| Bloodshot   | WebM, MOV          | MIT. Version 0.1.1, expect large changes |
| Vork        | MOV                | MIT or Apache 2.0                        |
| givemotion  | WebM, MOV          | MIT                                      |
| fframes     | Not in its README  | MIT                                      |

## Still to find out

- How does a real webcam recording go, with a real person reviewing?
- Does the editor work in the browser pane beside Claude Code, where folder access may be blocked? Switching apps is the main complaint about external editors.

## References

- [Editor agent contract](editor-agent-mcp.md) and [Video Editor overhaul](video-editor-overhaul.md)
- [HyperFrames rendering guide](https://github.com/heygen-com/hyperframes/blob/main/docs/guides/rendering.mdx)
- [OpenFilm](https://github.com/openfilm/openfilm), the closest product to this idea
- [Chase AI's Claude editing workflow](https://youtu.be/EYzW3slyG24), the source of the storyboard and notes steps
- [Payton Bilodeau's free tool ranking](https://youtu.be/vvGdsaCJWgA), the source of circled notes and saved lessons
