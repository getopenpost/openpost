<script lang="ts">
	import * as Avatar from '@openpost/ui/components/avatar';
	import type { components } from '#lib/api/types.js';
	import { workspaceInitials } from '#lib/workspace-initials.ts';
	let {
		person
	}: { person: Pick<components['schemas']['OwnerCustomer'], 'avatar_url' | 'email' | 'name'> } =
		$props();
</script>

<Avatar.Root class="size-9 shrink-0" aria-hidden="true">
	{#if person.avatar_url}<Avatar.Image src={person.avatar_url} alt="" />{/if}
	<Avatar.Fallback class="bg-muted text-xs font-medium text-muted-foreground">
		{workspaceInitials(person.name || person.email.split('@')[0])}
	</Avatar.Fallback>
</Avatar.Root>
