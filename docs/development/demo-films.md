# Record announcement videos

Short narrated videos of the real app, for release posts on X and LinkedIn, and
terminal recordings of the `openpost` CLI. Both run against the disposable
browser-test server and sample accounts, so no production data or social
credentials are involved. The README GIFs have their own pipeline; see
[readme-demos.md](readme-demos.md).

```sh
timeout 900 bun run capture:film                       # every film
timeout 900 bun run capture:film -- -g tracked-links   # one film
timeout 600 bun run capture:cli-demo -- -g post-draft  # one terminal demo
```

Outputs go to ignored `tmp/films/<name>/`: `<name>.mp4` (1920x1080, H.264,
AAC at -16 LUFS) and `<name>.srt` captions for X and LinkedIn uploads. Videos are
not committed.

## App films

A film is a script in `tests/capture/films/`, registered in
`tests/capture/films.spec.ts`. `setup` signs in and opens the first screen with
the real clock; nothing is recorded. `play` drives the recording:

| Call                                   | Effect                                                         |
| -------------------------------------- | -------------------------------------------------------------- |
| `film.say(text)`                       | Starts a narrated line now; actions continue while it plays    |
| `film.finishLine()`                    | Holds the picture until the line and a short breath end        |
| `film.click(locator)`                  | Glides the drawn cursor there, presses and ripples             |
| `film.move(locator)`                   | Glides without clicking                                        |
| `film.drag(from, to)`                  | Presses, glides in a straight line, releases (sliders)         |
| `film.type(text)` / `film.paste(text)` | Types at a human pace, or all at once                          |
| `film.zoom(level, { target })`         | Eases the camera; it centres `target`, then follows the cursor |
| `film.scroll(locator)`                 | Eases the target's scroll container until it reaches the top   |
| `film.wait(ms)` / `film.until(check)`  | Advances frames for a time or until the app reaches a state    |

The recorder installs Playwright's clock and pauses every CSS transition and Web
Animation, including those in same-origin preview iframes. Each frame advances
the clock and the animations by exactly 1/60 s before Chrome renders it, so
playback is smooth no matter how slow the machine is. The camera re-renders at
its zoom level, so zoomed text stays sharp. Stay at or below 1.5x zoom.

Keep a launch clip at 12 to 20 seconds and a walkthrough under 30: one feature,
lines of about ten words each, each line saying what the viewer gains. Show the result on screen
when the line names it. Start where the feature starts, with no title cards,
and end on the finished result. Use sample names, never real customers.

### Voice

Lines are spoken by [Kokoro](https://github.com/thewh1teagle/kokoro-onnx), a
local open model run through `uv`; the first run downloads about 350 MB into
`tmp/films/models/`. Each line is cached by voice and text, so changing one line
re-synthesizes only that line. The default voice is `kokoro:af_heart`. Change it per
film with `voice`, or for one run with `OPENPOST_FILM_VOICE`, which writes
`<film>-<voice>.mp4` beside the default take so voices can be compared:

```sh
OPENPOST_FILM_VOICE=kokoro:am_michael bun run capture:film
```

Good Kokoro voices to compare: `af_heart`, `af_bella`, `am_michael`, `am_fenrir`,
`bf_emma`, `bm_george`. For ElevenLabs, set
`ELEVENLABS_API_KEY` and use `elevenlabs:<voice id>`.

Write numbers and names the way they sound. Check difficult lines with a transcript.
A word Whisper mishears is usually slurred, so rephrase it:

```sh
ffmpeg -i tmp/films/tracked-links/tracked-links.mp4 -ac 1 -ar 16000 /tmp/voice.wav
uv run --python 3.12 --with faster-whisper --with soundfile python -c "
import soundfile as sf; from faster_whisper import WhisperModel
audio, _ = sf.read('/tmp/voice.wav', dtype='float32')
for s in WhisperModel('base.en', compute_type='int8').transcribe(audio)[0]: print(s.text)"
```

### Check before posting

Watch the whole video with sound. Then check a contact sheet for cropped dialogs,
loading states and unreadable text:

```sh
ffmpeg -i tmp/films/<name>/<name>.mp4 -vf "fps=2,scale=480:-1,tile=6x5" -frames:v 1 /tmp/sheet.png
```

## CLI demos

Each `.tape` file in `tests/capture/cli/` is a [VHS](https://github.com/charmbracelet/vhs)
script that sources `settings.tape` for the shared size, font and theme. The spec
builds the CLI from `apps/cli`, creates a sample user and workspace, and runs the
tape with `OPENPOST_INSTANCE`, `OPENPOST_TOKEN` and `OPENPOST_WORKSPACE` already
set, so tapes start straight at the commands. Put setup in a `Hide` block and keep
output narrow enough not to wrap at 1080p. VHS comes from the project Devenv
environment.
