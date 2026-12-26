<script lang="ts">
	import { ColorRow } from '@openpost/web/lib/components/editor-density/index.ts';

	const brandColors = [
		{ id: 'green', name: 'Tram green', value: '#1f5c4a' },
		{ id: 'orange', name: 'Kiln orange', value: '#e4572e' },
		{ id: 'paper', name: 'Paper', value: '#f3e9dc' },
		{ id: 'ink', name: 'Ink', value: '#20242b' }
	];
	let ink = $state('#1f5c4a');
	let paper = $state('#f3e9dc');
</script>

<div class="video-editor-theme grid w-65 max-w-full gap-4">
	<p class="rounded-md p-4 text-lg font-semibold" style:color={ink} style:background-color={paper}>
		Autumn sale
	</p>
	<div>
		<ColorRow
			label="Ink"
			value={ink}
			defaultValue="#1f5c4a"
			{brandColors}
			oninput={(next) => (ink = next)}
			oncommit={(next) => (ink = next)}
		/>
		<ColorRow
			label="Paper"
			value={paper}
			defaultValue="#f3e9dc"
			{brandColors}
			oninput={(next) => (paper = next)}
			oncommit={(next) => (paper = next)}
		/>
	</div>
</div>
