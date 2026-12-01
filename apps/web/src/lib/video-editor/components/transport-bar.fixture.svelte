<script lang="ts">
	import * as Tooltip from '#lib/components/ui/tooltip/index.ts';
	import TransportBar from './transport-bar.svelte';
</script>

<Tooltip.Provider>
	<TransportBar projectId="project" />
</Tooltip.Provider>
