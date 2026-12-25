# Phone HDR to SDR pipeline (and what HDR output would take)

Phone footage recorded on modern iPhones (Dolby Vision Profile 8 over HLG) and Android devices (HLG or HDR10 PQ) uses 10-bit BT.2020 YCbCr with an HDR transfer function (`arib-std-b67` / `hlg` or `smpte2084` / `pq`). Dolby Vision Profile 5 (proprietary IPTPQc2) has no standard backward-compatible base layer and is flagged as unsupported on import instead of displaying wrong colours.

## Shared HDR-to-SDR tone-mapping curve and WASM SIMD kernel

`apps/web/src/lib/video-editor/media/hdr-tone-map.ts` (with colour tags read by `hdr-color-info.ts`) and `apps/web/src/lib/video-editor/media/planar-kernel/assembly/hdr.as` share one deterministic curve across thumbnails (`probe.worker.ts`), filmstrips (`filmstrip-extraction.worker.ts`), scrub prewarm (`decoder-prewarm.worker.ts`), proxies (`proxy-worker.ts`), paused preview (`hdr-preview-decoder.ts` + `preview-layer.svelte`), stills and rendered exports (`render-video-decoder.ts`).

1. **Shrink first**: Oversized 10/12-bit planes halve in-place via `halvePlane16` (WebAssembly SIMD 2x2 averaging) down to the power-of-two size needed by the output (for example 4K to 1080p for export, or 4K to 480x270 for thumbnails and filmstrips) before colour conversion.
2. **Precomputed 65x65x65 3D YUV->YUV table**: Baked once per source colour kind (`bakeHdrLattice`) from the exact reference curve:
   - **YCbCr decode**: Unpack 10/12/8-bit planes using the source colour matrix (BT.2020 NCL by default for HDR) into non-linear `R'G'B'` in `[0, 1]`.
   - **EOTF to SDR-relative linear light** (diffuse white `1.0 = 203 nits`, ITU-R BT.2408):
     - **PQ (SMPTE ST 2084)**: exact inverse EOTF scaled by `10000 / 203`.
     - **HLG (ARIB STD-B67 / BT.2100)**: inverse OETF followed by the 1000-nit reference display OOTF (`gamma = 1.2`, `L = E * Ys^0.2`), scaled by `1000 / 203`, so HLG 75% diffuse white lands at `L = 1.0`.
   - **C1 smooth luminance shoulder** (`knee k = 0.75`):
     - `Y <= 0.75`: `Y_out = Y` (shadows, skin tones and midtones stay 1:1 linear).
     - `Y > 0.75`: `t = (Y - 0.75) / 0.25`, `Y_out = 0.75 + 0.25 * (t / (1 + t))`.
     - RGB scales by `Y_out / Y`, with smoothstep highlight desaturation (`0.65` max) above `Y_out = 0.80`.
   - **Gamut conversion to BT.709**: Exact ITU-R BT.2087 3x3 matrix for BT.2020 (or D65 matrix for Display P3), followed by luminance- and hue-preserving soft gamut clipping into `[0, 1]`.
   - **SDR encoding**: Limited-range BT.709 `I420` (`VIDEO_COLOR_SPACE`).
3. **Direct YUV->YUV lookup**: `applyHdrLook10` / `applyHdrLook8` evaluates the 65x65x65 table with 3-bit fractional SIMD trilinear weights directly into limited-range BT.709 `I420` (`mean < 0.5/255`, `max < 3/255` vs the exact JS curve; under 10 ms for 4K -> 1080p).
4. **Live preview**: During playback, the browser's `<video>` plays smoothly without stalling on WebCodecs; when paused, `HdrPreviewFrameProvider` paints the exact WASM-converted frame and falls back visibly to `<video>` on error.

## Instant export vs rendered SDR

- **Homogeneous HDR cuts**: When every picture of an export is copied from streams with the same HDR signalling (no edits, overlays, or SDR clips), instant export (`instant-plan.ts` + `packet-copy.ts`) copies packets directly and preserves the HDR `colr` tags.
- **Mixed or rendered exports**: Whenever HDR is combined with SDR clips or rendered pictures, `instant-plan.ts` and partial picture copying (`splice-job.ts`) disable packet copying so HDR packets are never joined with SDR BT.709 pictures; the source converts through the shared curve to BT.709 SDR.

## What native HDR output would take (out of scope)

Supporting end-to-end rendered HDR10 / HLG output in a future milestone would require:

1. **Wide-precision working buffers**: Upgrade the WebGL2 / WebGPU compositor and effect passes from 8-bit `RGBA8` to `RGBA16F` (linear scene/display float), and add a 10-bit (`I420P10`) planar compositor path so effects, blends, transitions and colour wheels preserve >1.0 specular headroom without banding.
2. **Sequence colour management**: Add a sequence working/output colour space setting (`SDR BT.709`, `HDR HLG BT.2020`, `HDR PQ BT.2020`), map SDR graphics/titles/overlays into HDR at 203 nits diffuse white, and inverse-tone-map or reference-white-place SDR clips placed on an HDR timeline.
3. **10-bit WebCodecs encoding**: Probe and select 10-bit encoder profiles (`hev1.2.4...` Main 10, `av01.0.08M.10...`, `vp09.02.10...`), feed `I420P10` `VideoFrame`s tagged with `bt2020` primaries and `hlg`/`pq` transfer, and expose browser/hardware capability gating in preflight.
4. **HDR container metadata**: Mux `colr` (`nclx`), `mDCv` (Mastering Display Colour Volume) and `cLLi` (Content Light Level Information) boxes in MP4/MOV/MKV, plus optional Dolby Vision `dvcC`/`dvvC` and RPU preservation for pass-through workflows.
5. **HDR display preview and scopes**: Use extended-range canvas presentation (`rec2100-hlg` / `rec2100-pq` or WebGPU `toneMapping: { mode: 'extended' }`) on HDR-capable displays with SDR fallback, and add PQ nit / HLG % graticules to the Waveform and Parade scopes.
