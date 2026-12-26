<script lang="ts">
	import * as Avatar from '@openpost/ui/components/avatar';

	const team = ['Marta Reis', 'Print Room', 'Studio Assistant'];
</script>

<Avatar.Group>
	{#each team as name (name)}
		<Avatar.Root size="lg">
			<Avatar.Fallback aria-label={name}>{Avatar.monogramFor(name)}</Avatar.Fallback>
		</Avatar.Root>
	{/each}
	<Avatar.GroupCount>+2</Avatar.GroupCount>
</Avatar.Group>
