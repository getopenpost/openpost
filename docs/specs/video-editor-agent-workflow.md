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

A Claude Code that had never seen OpenPost got a recording with mistakes in it and one sentence of instructions, once with the editor and once with only a shell. Both used HyperFrames and Sonnet 5.6. The short recording is 45 seconds with 2 mistakes, the long one 3 minutes 23 with 8. Then both were asked to change the color and size of the prices in one animated graphic.

|                            | Short, OpenPost | Short, shell | Long, OpenPost | Long, shell |
| -------------------------- | --------------- | ------------ | -------------- | ----------- |
| First full video           | 6.4 min         | 6.7 min      | 13.0 min       | 11.8 min    |
| Cost at API prices         | $0.41           | $0.40        | $0.70          | $0.50       |
| Requests to the model      | 18              | 13           | 33             | 16          |
| The change, new file ready | 62 s            | about 62 s   | about 77 s     | 87 s        |
| Cost of the change         | $0.06           | $0.03        | $0.10          | $0.03       |

- **Short videos now cost the same.** Before the work under [Making it cheaper](#making-it-cheaper) the short one took 50 requests, $1.35 and 12 minutes with OpenPost.
- **Long videos still cost more with OpenPost.** It took twice as many requests. About eight of the 33 went to waiting for, stopping and restarting renders.
- **A change is about as fast either way.** OpenPost renders one graphic again and exports in 2 to 4 seconds. The shell renders the whole video again: 55 seconds for the short one, 76 for the long one, and more the longer it gets.
- **The cuts.** Both ways removed all 10 mistakes. OpenPost left up to 0.4 seconds of the removed words at each cut, and the shell did not. Word times from the speech model start 0.2 seconds late after a pause. That is fixed: the same calls on the same recordings now leave nothing.
- **Recording edges.** Cutting the first or last word keeps the original lead-in or tail. A short gap without words is removed only when it sits between the selection and an earlier cut in the same recording. The time shown before deletion includes that gap.
- **Look.** Equally good on the short video. On the long one the shell looked better: it gave every chart half the picture, where OpenPost used small cards. The page is firmer about that now, but no run has tested it.
- **What only OpenPost gave.** Three moments to approve or leave a note, and a video that can still be changed by hand.

How far to trust this: each way ran once, a script gave the approvals, and the person was a drawn face with a generated voice. The agents reached OpenPost through a shell command that makes the same calls. Costs are computed from the token counts, as if each conversation started with 20,000 tokens. Both ways ran at the same time and waited for each other's renders. The changes are shown without that wait (35 s for the short shell run, 75 s for the long OpenPost run). The first videos include it, about two minutes for the long OpenPost run and one for the long shell run.

## Making it cheaper

Built. The agent reads the whole conversation again with every request, so what counts is how many requests there are and how long the replies in them are. Most of the old cost was the transcript, read twice at 290 characters per word, and looking up commands 11 times.

1. **Numbered words.** The transcript answers in lines such as `15.4-20.6 | 36:The 37:pro 38:plan`. A cut names the numbers, and a cut never renumbers the words that stay. A graphic is placed on word numbers, so nobody converts seconds to frames. All numbers in one request mean what they meant before it, even when a correction in it changes how many words there are.
2. **The dozen commands every video needs are on the workflow page**, each as one line with its arguments. Any other lookup answers in one line per command too.
3. **One call does a whole step.** Import, place, transcribe and return the words. Cut, check, ask and wait for the answer. Export and wait. A step stops at its first failure and says what was done.
4. **Short names.** Clips and media go by the first 8 characters of their id. Unlike `c3`, that name survives a reload and needs no list.
5. **Limits on reply size** in the tests, so a common reply cannot grow back unnoticed.

Transcript formats, tested with Sonnet on 314 made-up words of which 40 had to go:

| Format                     | Tokens | Runs that cut exactly the right words |
| -------------------------- | ------ | ------------------------------------- |
| Before                     | 47,400 | 2 of 2                                |
| Table, one word per line   | 3,300  | 5 of 5                                |
| Lines, every word numbered | 1,700  | 5 of 5                                |
| Lines without numbers      | 850    | 3 of 5                                |

Claude Code saves a reply of more than 50,000 characters to a file instead of showing it ([limits](https://code.claude.com/docs/en/mcp)). That used to happen after about 160 words. The whole transcript of the long test recording is now 5,500 characters.

Left out on purpose: a command line tool instead of MCP, which was cheaper but less reliable in [one benchmark](https://thinkrun.ai/blog/playwright-cli-vs-mcp); letting agents send scripts to run, because the saving is mostly in what we send back; and CSV or TOON for everything, because sending fewer fields matters more.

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
- Does the firmer rule about half the picture make longer videos look better?
- Does the editor work in the browser pane beside Claude Code, where folder access may be blocked? Switching apps is the main complaint about external editors.

## References

- [Editor agent contract](editor-agent-mcp.md) and [Video Editor overhaul](video-editor-overhaul.md)
- [HyperFrames rendering guide](https://github.com/heygen-com/hyperframes/blob/main/docs/guides/rendering.mdx)
- [OpenFilm](https://github.com/openfilm/openfilm), the closest product to this idea
- [Chase AI's Claude editing workflow](https://youtu.be/EYzW3slyG24), the source of the storyboard and notes steps
- [Payton Bilodeau's free tool ranking](https://youtu.be/vvGdsaCJWgA), the source of circled notes and saved lessons
