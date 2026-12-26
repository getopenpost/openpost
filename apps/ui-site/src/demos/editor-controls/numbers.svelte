<script lang="ts">
	import { NumberControl } from '@openpost/web/lib/components/editor-density/index.ts';

	let opacity = $state(0.8);
	let angle = $state(-12);
	let width = $state(1080);
	let mixed = $state<number | null>(null);
</script>

<div class="video-editor-theme w-65 max-w-full">
	<NumberControl
		label="Opacity"
		value={opacity}
		min={0}
		max={1}
		step={0.01}
		displayScale={100}
		unit="%"
		defaultValue={1}
		oncommit={(next) => (opacity = next)}
	/>
	<NumberControl
		label="Angle"
		value={angle}
		min={-180}
		max={180}
		unit="°"
		defaultValue={0}
		oncommit={(next) => (angle = next)}
	/>
	<NumberControl label="Width" value={width} unit="px" oncommit={(next) => (width = next)} />
	<NumberControl
		label="Corners"
		tooltip="The selected pictures have different corners"
		value={mixed}
		min={0}
		max={64}
		unit="px"
		oncommit={(next) => (mixed = next)}
	/>
	<NumberControl
		label="Locked"
		value={24}
		min={0}
		max={64}
		unit="px"
		disabled
		oncommit={() => {}}
	/>
</div>
