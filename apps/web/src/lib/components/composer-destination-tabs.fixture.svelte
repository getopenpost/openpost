<script lang="ts">
	import * as Tooltip from '#lib/components/ui/tooltip/index.ts';
	import type { ComponentProps } from 'svelte';
	import ComposerDestinationTabs from './composer-destination-tabs.svelte';

	let props: ComponentProps<typeof ComposerDestinationTabs> = $props();
</script>

<Tooltip.Provider delayDuration={0}>
	<ComposerDestinationTabs {...props} />
</Tooltip.Provider>
