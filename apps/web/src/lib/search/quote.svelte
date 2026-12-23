<script lang="ts">
	import type { Finding } from '@openpost/query-catalog';

	let { finding }: { finding: Finding } = $props();
</script>

<!-- prettier-ignore -->
{#each finding.excerpt as part, index (index)}{#if part.match}<mark
		class="rounded-[2px] bg-primary/15 text-inherit">{part.text}</mark
		>{:else}{part.text}{/if}{:else}{finding.title}{/each}
