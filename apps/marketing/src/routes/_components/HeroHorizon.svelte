<script lang="ts">
	import { DitherShader, DitherWave } from '@openpost/ui/components/dither';

	/** Distance in CSS pixels from the top of the field to the resting horizon. */
	let { horizon = 104 }: { horizon?: number } = $props();

	// Bound the canvas to the gap below the trial terms and the deepest swell.
	const BELOW = 172;
	const FIELD = `
float swell(float behind, float depth, float reach, float ink) {
  float lip = 1.0 - smoothstep(0.0, 5.0, abs(depth));
  float wash = 1.0 - smoothstep(0.0, reach, max(depth, -depth * 5.0));
  return max(behind * smoothstep(0.0, 7.0, -depth), ink * (0.48 * lip + 0.34 * wash));
}

float field(vec2 uv, vec2 res, float t) {
  float width = res.x * (heightPx / res.y);
  // Fit a full rolling crest even on a phone.
  float x = (uv.x - 0.5) * max(width, 560.0);
  float y = (1.0 - uv.y) * heightPx - horizonPx;
  float back = -46.0 + 22.0 * sin(x * 0.013 + t * 0.24)
    + 7.0 * sin(x * 0.023 - t * 0.16 + 1.3);
  float middle = -14.0 + 28.0 * sin(x * 0.0105 + t * 0.32 - 1.8)
    + 8.0 * sin(x * 0.018 + t * 0.19);
  float front = 34.0 + 38.0 * sin(x * 0.008 + t * 0.36 + 1.65);
  float tone = swell(0.0, y - back, 62.0, 0.72);
  tone = swell(tone, y - middle, 86.0, 1.0);
  return swell(tone, y - front, 88.0, 0.76);
}
`;
	const PALETTE = [
		'transparent',
		'color-mix(in oklch, var(--marketing-soft-ink) 55%, transparent)',
		'--marketing-soft-ink'
	] as const;
</script>

<DitherShader
	field={FIELD}
	palette={PALETTE}
	uniforms={{ heightPx: horizon + BELOW, horizonPx: horizon }}
	fps={20}
	class="hero-horizon"
	style="--horizon-offset: {horizon}px; --horizon-below: {BELOW}px"
>
	{#snippet fallback()}
		<div class="still"><DitherWave /></div>
	{/snippet}
</DitherShader>

<style>
	:global(.hero-horizon) {
		position: absolute !important;
		z-index: -1;
		top: calc(var(--horizon-offset) * -1);
		left: 50%;
		width: 100vw;
		height: calc(var(--horizon-offset) + var(--horizon-below));
		transform: translateX(-50%);
	}
	.still {
		position: absolute;
		inset-inline: 0;
		top: 0;
		height: var(--horizon-offset);
		color: var(--marketing-soft-ink);
		opacity: 0.6;
	}
	:global(.hero-horizon:not([data-state='fallback'])) .still {
		display: none;
	}
	@media (forced-colors: active) {
		:global(.hero-horizon) {
			display: none;
		}
	}
</style>
