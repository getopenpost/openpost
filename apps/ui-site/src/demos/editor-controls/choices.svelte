<script lang="ts">
	import {
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '@openpost/web/lib/components/editor-density/index.ts';

	const fits = ['Fill', 'Fit'].map((label) => ({ value: label, label }));
	const formats = ['Square', 'Portrait', 'Landscape', 'Story', 'Banner'].map((label) => ({
		value: label,
		label
	}));
	let fit = $state('Fill');
	let shape = $state('Portrait');
	let guides = $state(true);
</script>

<div class="video-editor-theme w-65 max-w-full">
	<SelectRow label="Shape" value={shape} options={formats} onchange={(next) => (shape = next)} />
	<SegmentedRow
		label="Picture"
		value={fit}
		options={fits}
		defaultValue="Fill"
		onchange={(next) => (fit = next)}
	/>
	<SwitchRow label="Guides" checked={guides} onchange={(next) => (guides = next)} />
	<SwitchRow label="Locked" checked={false} disabled onchange={() => {}} />
</div>
