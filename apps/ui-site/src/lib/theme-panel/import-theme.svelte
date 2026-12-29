<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { readThemeText, ThemeFileError } from '@openpost/ui/themes/transfer';
	import { draft } from '#lib/theme/draft.svelte.ts';

	let { open = $bindable(false) }: { open?: boolean } = $props();
	let text = $state('');
	let problem = $state('');
	let input = $state<HTMLInputElement | null>(null);

	let attempt = 0;

	function reset() {
		attempt++;
		problem = '';
	}

	async function take(source: string | File | undefined) {
		if (!source) return;
		reset();
		const current = attempt;
		if (input) input.value = '';
		try {
			if (source instanceof File && source.size > 12 * 1024 * 1024)
				throw new ThemeFileError('too-large', 'This theme file is larger than 12 MB.');
			const read = await readThemeText(source instanceof File ? await source.text() : source);
			if (current !== attempt || !open) return;
			draft.open(read);
			open = false;
			text = '';
		} catch (error) {
			if (current !== attempt || !open) return;
			problem = error instanceof ThemeFileError ? error.message : 'This theme could not be read.';
		}
	}
</script>

<Dialog.Root bind:open onOpenChange={reset}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Import a theme</Dialog.Title>
			<Dialog.Description>Your other themes stay as they are.</Dialog.Description>
		</Dialog.Header>
		<input
			bind:this={input}
			type="file"
			accept=".json,application/json"
			hidden
			onchange={(event) => take(event.currentTarget.files?.[0])}
		/>
		<Button
			variant="ghost"
			multiline
			type="button"
			class="flex-col rounded-lg border-dashed border-border px-4 py-6 hover:border-foreground/40"
			onclick={() => input?.click()}
			ondragover={(event) => event.preventDefault()}
			ondrop={(event) => {
				event.preventDefault();
				void take(event.dataTransfer?.files[0]);
			}}
		>
			<ThemeIcon role="upload" class="size-4 text-muted-foreground" />
			Choose or drop a theme file
		</Button>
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
					oninput={reset}
				/>
				<Button type="submit" variant="outline" disabled={!text.trim()}>Import</Button>
			</div>
		</form>
		{#if problem}<p class="text-sm text-destructive" role="alert">{problem}</p>{/if}
	</Dialog.Content>
</Dialog.Root>
