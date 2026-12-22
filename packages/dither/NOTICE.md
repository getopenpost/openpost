# Dither Kit source

The ordered dithering and alpha falloff in `src/paint.ts` are adapted from
[`pixel.ts`, `dither-paint.ts`, and `gradient.tsx`](https://github.com/Boring-Software-Inc/dither-kit/tree/1e7faee9aa252e499651e6736ed65f7a07d9a6bd/registry/dither-kit).
The button interaction is adapted from `button.tsx` at that revision. OpenPost
uses a binary mask and a fixed ink tint so hover and press change density without
increasing color contrast. The
directional gradients follow `gradient.tsx`.

Dither Kit's root `package.json` declares MIT. That revision has no separate
license file or copyright notice. Attribution: Boring Software Inc., Dither Kit.

OpenPost renders the shared 4 by 4 Bayer thresholds as a native-resolution SVG
mask. Buttons use two fixed colors; other surfaces retain the adapted alpha falloff. Svelte, React, and the existing semantic component recipes own the
controls, chart data, focus, and interaction. No React, Motion, chart engine,
remote assets, or continuous rendering loop is required.

`scripts/style-star-history.mjs` uses the same Bayer thresholds and the
per-column alpha falloff from `dither-paint.ts` to fill the area under the
existing star-history curve. The SVG and PNG backgrounds stay transparent.

Additional visual references: [Canvas UI](https://github.com/DavidHDev/canvas-ui/tree/34b1e46cd8dc56b8a1e7746561104008bdabee5c/src/lib)
and [DitherKit](https://ditherkit.com/). Canvas UI's `DitheredObject` and
`RetroDither` Svelte wrappers and renderers were inspected. Its MIT + Commons
Clause license restricts redistribution of components and ports; no Canvas UI
code is included here. DitherKit's browser demo informed the pixel treatment;
no application code or artwork was copied. `dither-field.svelte` is OpenPost's
own geometric wave field, using the attributed Bayer thresholds above.

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

# dithercn source

`src/engine/` is adapted from dithercn's `lib/dither`
([opencoredev/dithercn](https://github.com/opencoredev/dithercn/tree/3b1e85384c9ab05d381612d5520342dc38809adb/registry),
MIT, Copyright (c) 2026 Leo and Shadcn Labs). Matrices, blue noise, colour
resolution, fill ramps, pattern geometry, image diffusion and the WebGL field
shader keep their algorithms. React hooks and components are replaced by
framework-free lifecycles (`createFrameLoop`, `mountDitherShader`,
`fillPatternSpec`); the Svelte chart and interface components in
`@openpost/ui` port dithercn's examples onto them. Colours resolve through
OpenPost theme tokens, and cells default to 2 CSS pixels. The marketing home
page adapts dithercn's ripple, ridgeline, flow, orb, halftone and silk
backgrounds in `apps/marketing/src/routes/_components/landing/scenes.ts`.

MIT License: Permission is hereby granted, free of charge, to any person
obtaining a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including without
limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom
the Software is furnished to do so, subject to the following conditions: The
above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS
IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.
