<script lang="ts">
	import { DitherShader } from '@openpost/ui/components/dither';

	const swell = `float field(vec2 uv, vec2 res, float t) {
		float wave = sin(uv.x * 7.0 + t * 0.6) * 0.12 + sin(uv.x * 13.0 - t * 0.4) * 0.06;
		return smoothstep(1.0, 0.0, uv.y + wave) * 0.8;
	}`;
</script>

<DitherShader field={swell} palette={['--card', '--chart-2']} class="h-40 w-full rounded-lg" />
