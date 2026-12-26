<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { applyThemeFonts } from '@openpost/ui/themes/builder';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeFontFace } from '@openpost/ui/themes/contracts';
	import type { ThemeFileFont } from '@openpost/ui/themes/transfer';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import { guessFont, readFontFile, type FontFileGuess } from './font-files.ts';

	/** Adds someone's own font. The file stays in this browser and travels inside the theme file. */
	let { open = $bindable(false) }: { open?: boolean } = $props();

	interface Chosen extends FontFileGuess {
		name: string;
		data: string;
	}
	const MOST = 16;
	const NAMES: Record<number, string> = {
		100: 'Thin',
		200: 'Extra light',
		300: 'Light',
		400: 'Regular',
		500: 'Medium',
		600: 'Semibold',
		700: 'Bold',
		800: 'Extra bold',
		900: 'Black'
	};

	let chosen = $state<Chosen[]>([]);
	let family = $state('');
	let licensed = $state(false);
	let problem = $state('');
	let input = $state<HTMLInputElement | null>(null);

	const upright = $derived(chosen.some(({ style }) => style === 'normal'));

	async function read(files: FileList | null | undefined) {
		problem = '';
		for (const file of files ?? []) {
			try {
				const data = await readFontFile(file);
				const guess = guessFont(file.name);
				chosen = [
					...chosen.filter(({ name }) => name !== file.name),
					{ ...guess, name: file.name, data }
				];
				family ||= guess.family;
			} catch (error) {
				problem = (error as Error).message;
			}
		}
		if (input) input.value = '';
	}

	function add(event: SubmitEvent) {
		event.preventDefault();
		const name = family.trim();
		const faces: ThemeFontFace[] = [];
		const files: ThemeFileFont[] = [];
		for (const { weights, style, data } of chosen)
			for (const weight of weights) {
				const id = `font-${crypto.randomUUID()}`;
				faces.push({
					id,
					family: name,
					sourceUrl: `asset:${id}`,
					format: 'woff2',
					weight,
					style,
					display: 'swap'
				});
				files.push({ id, data });
			}
		const others = draft.theme.fonts.filter((font) => font.family !== name);
		if (others.length + faces.length > MOST) {
			problem = `A theme can hold ${MOST} font files. Choose fewer weights.`;
			return;
		}
		const theme = { ...draft.theme, fonts: [...others, ...faces] };
		draft.addFonts(applyThemeFonts(theme, { heading: name, body: name }), files);
		open = false;
		chosen = [];
		family = '';
		licensed = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Add your own font</Dialog.Title>
			<Dialog.Description
				>Choose WOFF2 files, up to 2 MB each. Add bold and italic together.</Dialog.Description
			>
		</Dialog.Header>
		<form class="flex flex-col gap-4" onsubmit={add}>
			<input
				bind:this={input}
				type="file"
				accept=".woff2"
				multiple
				hidden
				onchange={(event) => read(event.currentTarget.files)}
			/>
			<button
				type="button"
				class="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border px-4 py-6 text-sm hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				onclick={() => input?.click()}
				ondragover={(event) => event.preventDefault()}
				ondrop={(event) => {
					event.preventDefault();
					void read(event.dataTransfer?.files);
				}}
			>
				<ThemeIcon role="upload" class="size-4 text-muted-foreground" />
				Choose or drop files
			</button>
			{#if chosen.length > 0}
				<ul class="flex flex-col gap-1 text-sm">
					{#each chosen as file (file.name)}
						<li class="flex items-center gap-2">
							<span class="min-w-0 flex-1 truncate">{file.name}</span>
							<span class="shrink-0 text-xs text-muted-foreground"
								>{file.weights.length > 1 ? 'All weights' : NAMES[file.weights[0]!]}{file.style ===
								'italic'
									? ' italic'
									: ''}</span
							>
							<Button
								variant="ghost"
								size="icon-xs"
								aria-label="Remove {file.name}"
								onclick={() => (chosen = chosen.filter((other) => other !== file))}
								><ThemeIcon role="close" /></Button
							>
						</li>
					{/each}
				</ul>
				<div class="grid gap-1.5">
					<Label for="own-font-name">Name</Label>
					<Input id="own-font-name" bind:value={family} maxlength={80} required />
				</div>
				<label class="flex items-start gap-2.5 text-sm">
					<Checkbox bind:checked={licensed} class="mt-0.5" />
					I have the right to use this font in my workspace.
				</label>
			{/if}
			{#if problem || (chosen.length > 0 && !upright)}
				<p class="text-sm text-destructive" role="alert">
					{problem || 'Add an upright file too. Italic cannot stand alone.'}
				</p>
			{/if}
			<Dialog.Footer>
				<Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
				<Button type="submit" disabled={!upright || !family.trim() || !licensed}>Add font</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
