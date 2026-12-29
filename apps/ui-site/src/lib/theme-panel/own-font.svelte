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
	import { BUNDLED_THEME_FONTS, BUNDLED_THEME_FONT_IDS } from '@openpost/ui/themes/bundled-fonts';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import { guessFont, readFontFile, type FontFileGuess } from './font-files.ts';
	import { weightName } from './weights.ts';

	/** Adds someone's own font. The file stays in this browser and travels inside the theme file. */
	let { open = $bindable(false) }: { open?: boolean } = $props();

	interface Chosen extends FontFileGuess {
		name: string;
		data: string;
	}
	const MOST = 16;

	let chosen = $state<Chosen[]>([]);
	let family = $state('');
	let licensed = $state(false);
	let problem = $state('');
	let input = $state<HTMLInputElement | null>(null);

	let session = 0;
	let pending = $state(0);

	function reset() {
		session++;
		pending = 0;
		chosen = [];
		family = '';
		licensed = false;
		problem = '';
	}

	const upright = $derived(chosen.some(({ style }) => style === 'normal'));

	async function read(files: FileList | null | undefined) {
		const current = session;
		const batch = Array.from(files ?? []);
		if (input) input.value = '';
		problem = '';
		pending++;
		for (const file of batch) {
			try {
				const data = await readFontFile(file);
				if (current !== session) return;
				const guess = guessFont(file.name);
				chosen = [
					...chosen.filter(({ name }) => name !== file.name),
					{ ...guess, name: file.name, data }
				];
				family ||= guess.family.slice(0, 80);
			} catch (error) {
				if (current !== session) return;
				problem = error instanceof Error ? error.message : 'This font could not be read.';
			}
		}
		pending--;
	}

	function add(event: SubmitEvent) {
		event.preventDefault();
		if (pending || !upright || !licensed) return;
		const name = family.trim();
		if (!/^[a-zA-Z0-9 _.,:'-]{1,80}$/.test(name)) {
			problem = 'Use a font name with Latin letters, numbers or spaces.';
			return;
		}
		if (BUNDLED_THEME_FONT_IDS.some((id) => BUNDLED_THEME_FONTS[id].family === name)) {
			problem = 'That name belongs to a built-in font. Choose another name.';
			return;
		}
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
		reset();
	}
</script>

<Dialog.Root bind:open onOpenChange={reset}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Add your own font</Dialog.Title>
			<Dialog.Description>
				Choose WOFF2 files, up to 2 MB each. Add bold and italic together.
			</Dialog.Description>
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
			<Button
				variant="ghost"
				multiline
				type="button"
				class="flex-col rounded-lg border-dashed border-border px-4 py-6 hover:border-foreground/40"
				onclick={() => input?.click()}
				ondragover={(event) => event.preventDefault()}
				ondrop={(event) => {
					event.preventDefault();
					void read(event.dataTransfer?.files);
				}}
			>
				<ThemeIcon role="upload" class="size-4 text-muted-foreground" />
				Choose or drop files
			</Button>
			{#if chosen.length > 0}
				<ul class="flex flex-col gap-1 text-sm">
					{#each chosen as file (file.name)}
						<li class="flex items-center gap-2">
							<span class="min-w-0 flex-1 truncate">{file.name}</span>
							<span class="shrink-0 text-xs text-muted-foreground">
								{file.weights.length > 1
									? 'All weights'
									: weightName(file.weights[0]!)}{file.style === 'italic' ? ' italic' : ''}
							</span>
							<Button
								variant="ghost"
								size="icon-xs"
								aria-label="Remove {file.name}"
								onclick={() => (chosen = chosen.filter((other) => other !== file))}
							>
								<ThemeIcon role="close" />
							</Button>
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
				<p class="text-sm wrap-anywhere text-destructive" role="alert">
					{problem || 'Add an upright file too. Italic cannot stand alone.'}
				</p>
			{/if}
			<Dialog.Footer>
				<Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
				<Button type="submit" disabled={pending > 0 || !upright || !family.trim() || !licensed}>
					Add font
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
