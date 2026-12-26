<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { ThemeFileError } from '@openpost/ui/themes/transfer';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import { readAnything } from '#lib/theme/links.ts';

	let { open = $bindable(false) }: { open?: boolean } = $props();
	let text = $state('');
	let problem = $state('');
	let input = $state<HTMLInputElement | null>(null);

	async function take(source: string) {
		try {
			draft.open(await readAnything(source));
			open = false;
			text = '';
		} catch (error) {
			problem = error instanceof ThemeFileError ? error.message : 'This theme could not be read.';
		}
	}

	async function takeFile(file: File | undefined) {
		if (file) await take(await file.text());
		if (input) input.value = '';
	}
</script>

<Dialog.Root bind:open onOpenChange={() => (problem = '')}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Import a theme</Dialog.Title>
			<Dialog.Description>Undo brings back the theme you have now.</Dialog.Description>
		</Dialog.Header>
		<input
			bind:this={input}
			type="file"
			accept=".json,application/json"
			hidden
			onchange={(event) => takeFile(event.currentTarget.files?.[0])}
		/>
		<button
			type="button"
			class="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border px-4 py-6 text-sm hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			onclick={() => input?.click()}
			ondragover={(event) => event.preventDefault()}
			ondrop={(event) => {
				event.preventDefault();
				void takeFile(event.dataTransfer?.files[0]);
			}}
		>
			<ThemeIcon role="upload" class="size-4 text-muted-foreground" />
			Choose or drop a theme file
		</button>
		<form
			class="grid gap-1.5"
			onsubmit={(event) => {
				event.preventDefault();
				void take(text);
			}}
		>
			<Label for="theme-link">Or paste a link</Label>
			<div class="flex gap-2">
				<Input
					id="theme-link"
					dir="ltr"
					autocomplete="off"
					spellcheck="false"
					bind:value={text}
					oninput={() => (problem = '')}
				/>
				<Button type="submit" variant="outline" disabled={!text.trim()}>Import</Button>
			</div>
		</form>
		{#if problem}<p class="text-sm text-destructive" role="alert">{problem}</p>{/if}
	</Dialog.Content>
</Dialog.Root>
