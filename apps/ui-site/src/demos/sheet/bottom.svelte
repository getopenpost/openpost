<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Sheet from '@openpost/ui/components/sheet';
	import Image from '@lucide/svelte/icons/image';
	import Type from '@lucide/svelte/icons/type';
	import Video from '@lucide/svelte/icons/video';

	const tools = [
		{ name: 'Media', Icon: Image },
		{ name: 'Text', Icon: Type },
		{ name: 'Clips', Icon: Video }
	];
</script>

<Sheet.Root>
	<Sheet.Trigger>
		{#snippet child({ props })}<Button {...props} variant="outline">Editor tools</Button>{/snippet}
	</Sheet.Trigger>
	<Sheet.Content side="bottom">
		<Sheet.Header>
			<Sheet.Title>Tools</Sheet.Title>
			<Sheet.Description class="sr-only">Choose what to add.</Sheet.Description>
		</Sheet.Header>
		<div class="mx-auto grid w-full max-w-md grid-cols-3 gap-2 px-4 pb-6">
			{#each tools as { name, Icon } (name)}
				<Button variant="ghost" class="h-20! flex-col"><Icon class="size-5" />{name}</Button>
			{/each}
		</div>
	</Sheet.Content>
</Sheet.Root>
