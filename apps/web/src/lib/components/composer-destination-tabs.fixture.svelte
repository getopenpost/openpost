<script lang="ts">
	import * as Tooltip from '@openpost/ui/components/tooltip';
	import type { ComponentProps } from 'svelte';
	import ComposerDestinationTabs from './composer-destination-tabs.svelte';

	let props: ComponentProps<typeof ComposerDestinationTabs> = $props();
</script>

<Tooltip.Provider delayDuration={0}>
	<ComposerDestinationTabs {...props} />
</Tooltip.Provider>
