<script lang="ts">
	import * as InputGroup from '@openpost/ui/components/input-group';
	import Search from '@lucide/svelte/icons/search';
	import X from '@lucide/svelte/icons/x';

	let query = $state('riso');
</script>

<InputGroup.Root class="max-w-xs">
	<InputGroup.Addon><Search /></InputGroup.Addon>
	<InputGroup.Input bind:value={query} placeholder="Search posts" aria-label="Search posts" />
	{#if query}
		<InputGroup.Addon align="inline-end">
			<InputGroup.Button size="icon-xs" aria-label="Clear search" onclick={() => (query = '')}>
				<X />
			</InputGroup.Button>
		</InputGroup.Addon>
	{/if}
</InputGroup.Root>
