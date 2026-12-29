<script lang="ts" module>
	/** Stays as it is from one example to the next. */
	let width = $state<'full' | 'phone'>('full');
</script>

<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import Monitor from '@lucide/svelte/icons/monitor';
	import Smartphone from '@lucide/svelte/icons/smartphone';
	import ExampleFrame from '#lib/frame/example-frame.svelte';
	import { toolbar } from '#lib/site/toolbar.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const widths = [
		{ id: 'full', name: 'Desktop', Icon: Monitor },
		{ id: 'phone', name: 'Phone', Icon: Smartphone }
	] as const;

	$effect(() => toolbar.show(controls));
</script>

<svelte:head>
	<title>{data.example.name} · OpenPost UI</title>
</svelte:head>

{#snippet controls()}
	<div class="hidden gap-1 md:@min-[16rem]:flex" role="group" aria-label="Preview width">
		{#each widths as { id, name, Icon } (id)}
			<Tip label={name}>
				{#snippet trigger(props)}
					<Button
						{...props}
						variant="ghost"
						size="icon-sm"
						class="aria-pressed:bg-muted aria-pressed:text-foreground"
						aria-label={name}
						aria-pressed={width === id}
						onclick={() => (width = id)}
					>
						<Icon />
					</Button>
				{/snippet}
			</Tip>
		{/each}
	</div>
{/snippet}

<div
	class={[
		'flex min-h-0 flex-1 flex-col',
		width === 'phone' && 'md:items-center md:bg-muted md:p-6'
	]}
>
	<ExampleFrame
		path={data.example.path}
		title="{data.example.name} with sample data"
		class={[
			'flex-1',
			width === 'phone' &&
				'md:max-h-[844px] md:w-[390px] md:rounded-xl md:shadow-(--theme-shadow-dialog) md:ring-1 md:ring-border'
		]}
	/>
</div>
