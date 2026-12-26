<script lang="ts">
	import { applyThemeColor } from '@openpost/ui/themes/recolor';
	import { themeColorHex } from '@openpost/ui/themes/builder';
	import type { ThemeColorToken } from '@openpost/ui/themes/contracts';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import { worn } from '#lib/theme/worn.svelte.ts';
	import type { ColorRow } from './colors.ts';
	import Row from './row.svelte';
	import Swatch from './swatch.svelte';

	let { row }: { row: ColorRow } = $props();
	const colors = $derived(draft.theme.schemes[worn.scheme]!.colors);
	let note = $state('');

	function tell(token: ThemeColorToken, asked: string, taken: boolean) {
		if (!taken) note = 'Text would be hard to read in that color, so it stays as it was.';
		else
			note =
				themeColorHex(colors[token]) === asked
					? ''
					: 'Moved to the nearest shade that can be read here.';
	}
</script>

<Row label={row.label} {note}>
	{#each row.parts as { name, token, on, border } (token)}
		<Swatch
			label={name ? `${row.label}, ${name.toLowerCase()}` : row.label}
			color={colors[token]}
			on={on && colors[on]}
			{border}
			change={(from, color) => applyThemeColor(from, worn.scheme, token, color)}
			onchanged={(asked, taken) => tell(token, asked, taken)}
		/>
	{/each}
</Row>
