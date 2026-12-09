<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import * as RadioGroup from '#lib/components/ui/radio-group/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		BUILT_IN_STYLES,
		BUILT_IN_THEMES,
		DEFAULT_THEME_COLOR,
		applyThemeBrandColor,
		themeColorHex,
		type ThemeManifest,
		type ThemeScheme
	} from '#lib/themes/index.ts';
	import { themeCodePointLength } from './theme-editor-model';
	import { parseThemeExternalErrorMessage } from './theme-editor-presenter';
	import ThemeThumbnail from './theme-thumbnail.svelte';

	/**
	 * Names a new theme and picks where it starts: a built-in style or one of
	 * the organization's themes. An optional brand colour is laid over it.
	 */
	interface Props {
		open: boolean;
		organizationThemes: { id: string; manifest: ThemeManifest }[];
		scheme: ThemeScheme;
		onCreate: (input: { name: string; manifest: ThemeManifest }) => Promise<void>;
	}

	let { open = $bindable(), organizationThemes, scheme, onCreate }: Props = $props();

	const styleSources = BUILT_IN_STYLES.flatMap((style) => {
		const manifest = BUILT_IN_THEMES.find(
			(theme) => theme.id === `${style.id}-${DEFAULT_THEME_COLOR}`
		);
		return manifest ? [{ key: `style:${style.id}`, label: style.name, manifest }] : [];
	});
	const sources = $derived([
		...styleSources,
		...organizationThemes.map((theme) => ({
			key: `theme:${theme.id}`,
			label: theme.manifest.name,
			manifest: theme.manifest
		}))
	]);

	let name = $state('');
	let sourceKey = $state(styleSources.find((source) => source.key === 'style:flat')?.key ?? '');
	let brand = $state('');
	let busy = $state(false);
	let error = $state('');

	const source = $derived(sources.find((candidate) => candidate.key === sourceKey) ?? sources[0]);
	const brandHex = $derived(
		brand.trim()
			? themeColorHex(brand.trim().startsWith('#') ? brand.trim() : `#${brand.trim()}`)
			: undefined
	);
	const brandInvalid = $derived(Boolean(brand.trim()) && !brandHex);
	const manifest = $derived(
		source && brandHex ? applyThemeBrandColor(source.manifest, brandHex) : source?.manifest
	);
	const nameLength = $derived(themeCodePointLength(name.trim()));
	const valid = $derived(nameLength >= 1 && nameLength <= 80 && !brandInvalid && Boolean(manifest));

	$effect(() => {
		if (!open) return;
		name = '';
		brand = '';
		error = '';
	});

	function preview(theme: ThemeManifest | undefined) {
		return theme?.schemes[scheme] ?? theme?.schemes[theme.supportedSchemes[0] ?? 'light'];
	}

	async function submit() {
		if (!valid || busy || !manifest) return;
		busy = true;
		error = '';
		try {
			await onCreate({ name: name.trim(), manifest });
			open = false;
		} catch (cause) {
			error = parseThemeExternalErrorMessage(cause, m.theme_library_create_failed());
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content aria-busy={busy} class="sm:max-w-2xl">
		<form
			class="space-y-5"
			onsubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<Dialog.Header>
				<Dialog.Title>{m.theme_studio_new_theme()}</Dialog.Title>
				<Dialog.Description>{m.theme_studio_new_theme_description()}</Dialog.Description>
			</Dialog.Header>

			<label class="grid gap-1.5 text-sm font-medium" for="theme-create-name">
				{m.theme_library_theme_name()}
				<Input
					id="theme-create-name"
					bind:value={name}
					autocomplete="off"
					placeholder={m.theme_studio_name_placeholder()}
					disabled={busy}
					autofocus
				/>
			</label>

			<fieldset class="space-y-2">
				<legend class="text-sm font-medium">{m.common_starting_point()}</legend>
				<RadioGroup.Root
					bind:value={sourceKey}
					disabled={busy}
					class="grid max-h-[22rem] grid-cols-2 gap-2 overflow-y-auto p-0.5 sm:grid-cols-3"
				>
					{#each sources as candidate (candidate.key)}
						<label
							class="group relative cursor-pointer overflow-hidden rounded-[var(--theme-radius-md,var(--radius))] border border-border transition-colors hover:border-foreground/30 has-focus-visible:ring-2 has-focus-visible:ring-ring has-data-[state=checked]:border-foreground/70 has-data-[state=checked]:ring-1 has-data-[state=checked]:ring-foreground/70"
						>
							<RadioGroup.Item value={candidate.key} aria-label={candidate.label} class="sr-only" />
							<ThemeThumbnail
								preview={preview(
									candidate.key === sourceKey && manifest ? manifest : candidate.manifest
								)}
								class="h-20"
							/>
							<span class="block truncate px-2.5 py-1.5 text-xs font-medium">{candidate.label}</span
							>
						</label>
					{/each}
				</RadioGroup.Root>
			</fieldset>

			<div class="grid gap-1.5 text-sm font-medium">
				<label for="theme-create-brand">{m.theme_studio_brand_color()}</label>
				<div class="flex items-center gap-2">
					<span
						class="size-9 shrink-0 rounded-[var(--theme-radius-sm,var(--radius))] border border-border"
						style:background={brandHex ?? 'transparent'}
						aria-hidden="true"
					></span>
					<Input
						id="theme-create-brand"
						bind:value={brand}
						class="w-40 font-mono uppercase"
						placeholder="#000000"
						autocomplete="off"
						spellcheck={false}
						aria-invalid={brandInvalid}
						aria-describedby="theme-create-brand-hint"
						disabled={busy}
					/>
				</div>
				<span id="theme-create-brand-hint" class="text-xs font-normal text-muted-foreground">
					{brandInvalid ? m.theme_studio_hex_invalid() : m.theme_studio_brand_color_optional()}
				</span>
			</div>

			{#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
			<Dialog.Footer>
				<Button type="button" intent="quiet" disabled={busy} onclick={() => (open = false)}
					>{m.common_cancel()}</Button
				>
				<Button type="submit" intent="focal" disabled={busy || !valid}>
					{busy ? m.theme_library_creating() : m.theme_studio_create_and_edit()}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
