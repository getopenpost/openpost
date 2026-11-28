<script lang="ts">
	import TimelinePanel from './timeline-panel.svelte';
	import { editorSelection } from '../editor-selection.svelte';
	let { onedit, topSpace = 0 }: { onedit: () => void; topSpace?: number } = $props();
</script>

<div style="width: 1100px; height: 400px" style:margin-top={`${topSpace}px`}>
	<TimelinePanel {onedit} />
</div>
<output aria-label="Selected clips">{editorSelection.itemIds.join(',')}</output>
