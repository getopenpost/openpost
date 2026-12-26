# Profiling OpenPost

## Record an editor operation

1. Append `?profile=1` to the app URL, or `&profile=1` if it already has a query, and reload. The choice lasts for that page session, including client navigation.
2. Open Chrome or Brave DevTools, select **Performance**, and start a recording.
3. Perform one operation, such as exporting a timeline, scrubbing a clip, or exporting an image. Stop recording after it finishes.
4. Expand the **OpenPost** custom tracks. Save the recording from DevTools to compare it with another revision.

The tracks cover video decoding, frame composition, encoder submission and backpressure, export finalization, proxy generation, filmstrip loading, and the Image Editor's load, canvas, save, preview, background removal, and export metrics. Video export workers inherit the page's profiling choice. Worker entries appear on their own thread in the recording.

The page writes the file. One worker mixes and encodes the sound (`export-audio.ts`), and several workers each compose and encode a segment of the picture (`render-segments.ts`), so expect overlapping composition and encoder spans on several threads. `hardware-export-probe.ts` runs a cached off-thread probe of hardware encoding speed, session capacity, and flush latency during idle preparation or when the Export dialog opens (stopping if the person edits or plays); if an export starts before a result is ready, it runs a single quick session check (bounded near 200 ms) and lets the first real segment measure the rest, falling back to software when hardware fails or is too slow. Up to ten encode with a software encoder; hardware worker count follows the probed session limit (bounded by memory and resolution), while render-ahead preparation uses at most one hardware session so preview decoding stays responsive. When the export can keep source pictures, up to twelve workers run (eight when the browser reports 8 GB of memory or less). Where the browser has no AAC encoder, the sound worker runs several copies of the bundled one on segments that overlap by a few packets. One browser-wide export shows how they compare: measure throughput end to end, not per worker.

With a software encoder (and when planar WebAssembly effects or picture copying beat the GPU round trip on a hardware encoder), frames are drawn in memory where possible. These have "Resample" and "Colour look" spans; a frame without them went through the GPU. Reading a GPU picture back is the slowest step of an export, so look for those frames first.

### Inspect the last export timing report

After any worker-backed video export finishes, a numeric-only summary is stored on `globalThis.__openpostLastExportTiming` (single slot, overwritten on the next export, zero project names, file paths, or user content). Open the browser DevTools Console and inspect `window.__openpostLastExportTiming` to read:

- Chosen path and sizing: `mode` (`hardware` or `software`), `composition` (`gpu` or `memory`), `width`, `height`, `fps`, `totalFrames`, `segments`, `hwWorkers`, `swWorkers`, `copyWorkers`.
- Wall timings and throughput: `probeMs`, `totalMs`, `finalizeMs`, `effectiveFps`.
- Aggregated worker counters: `decodeAndComposeMs`, `encodeSubmitMs`, `encodeWaitMs`, `flushMs`, `encoderOpens`, `encoderFlushes`, `gpuFrames`, `memoryFrames`, `passthroughFrames`, `hwEncodedFrames`, `swEncodedFrames`, `copiedFrames`, `staticFrames`, `partialFrames`, `repeatedFrames`.
- Cached probe snapshot: `probe` (`hwSupported`, `hwSingleFps`, `hwAggregateFps`, `hwSessions`, `hwOpenMs`, `hwFlushMs`, `hwGpuCanvasMs`, `swSingleFps`, `fallbackReason`).

When `?profile=1` is active, the same summary is also emitted as an `OpenPost/Export/Summary` marker on the DevTools Performance timeline and cleared immediately from the Performance buffer.

Composition includes its decode waits. Encoder submission includes both native encoder and output-writer backpressure. These overlapping durations are not additive, and they are not measurements of GPU kernel time. Use the browser's main-thread, worker, GPU, and network tracks to investigate the remaining time. The Video Editor also has an existing **Toggle performance overlay** command for preview frame rate and dropped frames.

An H.264 export copies a stretch of a clip when the clip fills the frame untouched and only small covers are on top (`splice-plan.ts`). Such a segment (`splice-segment.ts`) shows no decoder or encoder spans. It has a "Covers" span per frame for what is on top, and the rest of its time is spent changing the coded pictures. `reencodedSeconds` in the result says how much of the export was encoded, so compare it before comparing speed. A segment that turns out not to be copyable is encoded in the same worker and counts there.

Remove `profile=1` and reload to disable tracing. Normal use creates no profiling spans. Enabled spans use fixed operation names and contain no project names, media paths, or user content. They stay local and are cleared from the Performance Timeline after delivery to DevTools and PerformanceObserver, so a long export does not accumulate entries in app memory. Browser recordings themselves can contain URLs and screenshots; inspect them before sharing.

## Find repeated Svelte updates

On the development server, add `renderScan=1` to the URL and reload. The floating eye button toggles [Svelte Render Scan](https://github.com/khromov/svelte-render-scan), which outlines changed DOM elements throughout the app. It is dynamically loaded only in development with that explicit query. Production builds exclude the scanner.

The scanner observes DOM mutations. It does not count component executions or measure canvas drawing, decoding, or encoding. Keep it off during throughput measurements. For the reactive cause of an update, temporarily put [`$inspect.trace('operation')`](https://svelte.dev/docs/svelte/$inspect) first inside the relevant `$effect` or `$derived` function; remove it after diagnosis.

## Add a measurement

Use the shared adapter at the owning operation, including its failure and cancellation path:

```ts
import { startProfileSpan } from "#lib/performance/profiling.ts";

const finishProfile = startProfileSpan("Media", "Load waveform");
try {
  await loadWaveform();
} finally {
  finishProfile?.();
}
```

Use fixed area and operation names. Keep file names, URLs, IDs, text, and media out of profiling metadata. Reuse an existing operation metric where one exists. Worker jobs pass the explicit choice through their message contract and call `configureProfiling` before doing work. The adapter uses standard User Timing with [Chrome's custom-track metadata](https://developer.chrome.com/docs/devtools/performance/extension), so existing browser tools can consume it without a separate profiler service.

## Compare export performance

Use a disposable local copy of a real project with original media, several cuts, effects, transitions, and retained audio. Record its duration, frame rate, dimensions, codec, bitrate, browser version, and revision. Time asset loading separately from rendering, encoding, and finalization.

Alternate baseline and candidate runs in the same browser and repeat each at least twice. Keep other exports and test suites idle. Report the individual results and median; do not count a warm cache or a browser change as a code improvement. Run Chrome and Brave separately. Measure throughput with tracing and the DOM scanner off, then capture a diagnostic recording to explain the result.

Validate decoded output dimensions, duration, frame count, audio channels and amplitude, plus representative frames around cuts and transitions. A faster export with dropped frames or changed quality is not an equivalent result. Keep private project inputs, media, traces, and benchmark output under the ignored `tmp/` directory.

## Isolate encoder overhead

Prepare one corpus of rendered project frames before timing. Include motion, text, effects, and transitions. Feed identical pixel buffers, timestamps, and keyframe requests to the normal export library, direct WebCodecs, and, when available, the platform encoder. Match dimensions, frame rate, profile, bitrate mode, bitrate, color space, range, frame reordering, and latency settings. Confirm the native encoder's hardware status rather than inferring it from a requested hint.

Keep input preparation and final file writing outside the encoder comparison, and report startup separately. Validate every decoded output frame against the other paths, not just compressed file sizes. Container metadata can change file hashes without changing the video. A short repeated corpus isolates encoder overhead; it does not establish a throughput ceiling for a complete project. Follow it with alternating full-project exports through the production renderer.
