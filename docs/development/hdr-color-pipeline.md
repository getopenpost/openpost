# Phone HDR to SDR pipeline (and what HDR output would take)

Phone footage recorded on modern iPhones (Dolby Vision Profile 8.4 over HLG) and Android devices (HLG or HDR10 PQ) uses 10-bit BT.2020 YCbCr with an HDR transfer function (`arib-std-b67` / `hlg` or `smpte2084` / `pq`).

## Shared HDR-to-SDR tone-mapping curve

`apps/web/src/lib/video-editor/media/hdr-tone-map.ts` implements one deterministic curve shared by thumbnails (`probe.worker.ts`), filmstrips (`filmstrip-extraction.worker.ts`), scrub prewarm (`decoder-prewarm.worker.ts`), proxies (`proxy-worker.ts`), live preview (`hdr-preview-decoder.ts` + `preview-layer.svelte`), stills and rendered exports (`render-video-decoder.ts` + `render-export.ts`).

1. **YCbCr decode**: Unpack 10-bit/12-bit/8-bit planes (`I420P10`, `I422P10`, `I444P10`, `I420P12`, `I420`, `NV12`) using the source colour matrix (BT.2020 NCL by default for HDR) into non-linear `R'G'B'` in `[0, 1]`.
2. **EOTF to SDR-relative linear light** (diffuse white `1.0 = 203 nits`, ITU-R BT.2408):
   - **PQ (SMPTE ST 2084)**: exact inverse EOTF scaled by `10000 / 203`.
   - **HLG (ARIB STD-B67 / BT.2100)**: inverse OETF followed by the 1000-nit reference display OOTF (`gamma = 1.2`, `L = E * Ys^0.2`), scaled by `1000 / 203`, so HLG 75% diffuse white lands at `L = 1.0`.
3. **C1 smooth luminance shoulder** (`knee k = 0.75`):
   - `Y <= 0.75`: `Y_out = Y` (shadows, skin tones and midtones stay 1:1 linear).
   - `Y > 0.75`: `t = (Y - 0.75) / 0.25`, `Y_out = 0.75 + 0.25 * (t / (1 + t))`.
   - RGB scales by `Y_out / Y`, with smoothstep highlight desaturation (`0.65` max) above `Y_out = 0.80`.
4. **Gamut conversion to BT.709**: Exact ITU-R BT.2087 3x3 matrix for BT.2020 (or D65 matrix for Display P3), followed by luminance- and hue-preserving soft gamut clipping into `[0, 1]`.
5. **SDR encoding**: sRGB RGBA for canvases/stills/thumbnails, and limited-range BT.709 `I420` (`VIDEO_COLOR_SPACE`) for the memory compositor and export.

Instant export (`instant-plan.ts`, `packet-copy.ts`) and partial picture copying (`splice-job.ts`) reject HDR streams so HDR packets are never copied raw into an SDR output file.

## What native HDR output would take (out of scope)

Supporting end-to-end HDR10 / HLG output in a future milestone would require:

1. **Wide-precision working buffers**: Upgrade the WebGL2 / WebGPU compositor and effect passes from 8-bit `RGBA8` to `RGBA16F` (linear scene/display float), and add a 10-bit (`I420P10`) planar compositor path so effects, blends, transitions and colour wheels preserve >1.0 specular headroom without banding.
2. **Sequence colour management**: Add a sequence working/output colour space setting (`SDR BT.709`, `HDR HLG BT.2020`, `HDR PQ BT.2020`), map SDR graphics/titles/overlays into HDR at 203 nits diffuse white, and inverse-tone-map or reference-white-place SDR clips placed on an HDR timeline.
3. **10-bit WebCodecs encoding**: Probe and select 10-bit encoder profiles (`hev1.2.4...` Main 10, `av01.0.08M.10...`, `vp09.02.10...`), feed `I420P10` `VideoFrame`s tagged with `bt2020` primaries and `hlg`/`pq` transfer, and expose browser/hardware capability gating in preflight.
4. **HDR container metadata**: Mux `colr` (`nclx`), `mDCv` (Mastering Display Colour Volume) and `cLLi` (Content Light Level Information) boxes in MP4/MOV/MKV, plus optional Dolby Vision `dvcC`/`dvvC` and RPU preservation for pass-through workflows.
5. **HDR display preview and scopes**: Use extended-range canvas presentation (`rec2100-hlg` / `rec2100-pq` or WebGPU `toneMapping: { mode: 'extended' }`) on HDR-capable displays with SDR fallback, and add PQ nit / HLG % graticules to the Waveform and Parade scopes.
