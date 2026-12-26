<script lang="ts">
	import * as Card from '@openpost/ui/components/card';

	const measures = [
		{ name: 'Views', value: '12.8K' },
		{ name: 'Replies', value: '97' },
		{ name: 'Clicks', value: '412' }
	];
</script>

{#each measures as { name, value } (name)}
	<Card.Root size="sm" class="min-w-32">
		<Card.Header>
			<Card.Description>{name}</Card.Description>
			<Card.Title class="text-xl tabular-nums">{value}</Card.Title>
		</Card.Header>
	</Card.Root>
{/each}
