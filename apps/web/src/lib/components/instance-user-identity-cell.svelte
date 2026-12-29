<script lang="ts">
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { personInitials } from '#lib/workspace-initials.ts';
	import type { components } from '#lib/api/types.js';
	import * as Avatar from '@openpost/ui/components/avatar';

	type InstanceUser = components['schemas']['InstanceUserResponse'];

	let { user }: { user: InstanceUser } = $props();

	const displayName = $derived(user.display_name.trim() || user.email);
</script>

<div class="flex min-w-[min(13rem,70vw)] items-center gap-3">
	<Avatar.Root class="size-9">
		{#if user.avatar_url}
			<Avatar.Image src={user.avatar_url} alt="" />
		{/if}
		<Avatar.Fallback>{personInitials(displayName)}</Avatar.Fallback>
	</Avatar.Root>
	<div class="max-w-[min(13rem,50vw)] min-w-0">
		<TruncatedText as="p" text={displayName} class="text-sm font-medium" />
		<TruncatedText as="p" text={user.email} class="text-xs text-muted-foreground" />
	</div>
</div>
