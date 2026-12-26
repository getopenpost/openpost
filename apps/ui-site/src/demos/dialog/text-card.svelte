<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Label } from '@openpost/ui/components/label';
	import { Slider } from '@openpost/ui/components/slider';
	import { Switch } from '@openpost/ui/components/switch';
	import { Textarea } from '@openpost/ui/components/textarea';

	let open = $state(false);
	let text = $state('The second print is always better than the first.');
	let size = $state(28);
	let signed = $state(true);
</script>

<Dialog.Root bind:open>
	<Dialog.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline">Make a text card</Button>
		{/snippet}
	</Dialog.Trigger>
	<Dialog.Content size="wide" mobileLayout="fullscreen" class="content-start">
		<Dialog.Header>
			<Dialog.Title>Text card</Dialog.Title>
			<Dialog.Description class="sr-only">Turn a line of text into a picture.</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-6 sm:grid-cols-2">
			<div
				class="flex aspect-square flex-col justify-between overflow-hidden rounded-lg bg-brand p-6 text-brand-foreground max-sm:aspect-video"
			>
				<p class="leading-tight font-semibold text-balance" style:font-size="{size}px">{text}</p>
				{#if signed}<p class="text-sm">Little Tram Studio</p>{/if}
			</div>
			<div class="grid content-start gap-6">
				<div class="grid gap-2">
					<Label for="card-text">Text</Label>
					<Textarea id="card-text" rows={4} bind:value={text} />
				</div>
				<div class="grid gap-3">
					<Label>Size</Label>
					<Slider bind:value={size} min={18} max={40} ariaLabel="Size" />
				</div>
				<div class="flex items-center justify-between">
					<Label for="card-signed">Show studio name</Label>
					<Switch id="card-signed" bind:checked={signed} />
				</div>
			</div>
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
			<Button onclick={() => (open = false)}>Add to post</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
