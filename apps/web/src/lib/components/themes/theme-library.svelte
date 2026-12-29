<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { getCurrentLocale, onLocaleChange } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import {
		BUILT_IN_COLORS,
		BUILT_IN_STYLES,
		BUILT_IN_THEMES,
		BUILT_IN_TONES,
		DEFAULT_THEME_COLOR,
		DEFAULT_THEME_STYLE,
		type ThemeColorId,
		type ThemeManifest,
		type ThemeScheme,
		type ThemeStyleId,
		type ThemeToneId
	} from '@openpost/ui/themes/index';
	import ThemeLibraryBuiltins from './theme-library-builtins.svelte';
	import ThemeLibrarySwatches from './theme-library-swatches.svelte';
	import {
		builtInManifestReference,
		builtInThemeId,
		builtInThemeParts,
		DEFAULT_THEME_REFERENCE,
		sameThemeReference,
		themeReferenceKey,
		type ThemeChoice,
		type ThemeReference
	} from './theme-library-model';
	import type { ThemeLibraryItem } from './theme-library-types';

	const builtInThemes: ThemeLibraryItem[] = BUILT_IN_THEMES.map((manifest) => ({
		manifest,
		reference: builtInManifestReference(manifest.id, manifest.revision),
		source: 'builtin',
		state: 'published'
	}));

	interface Props {
		organizationThemes?: ThemeLibraryItem[];
		selectedReference?: ThemeReference;
		workspaceReference?: ThemeReference;
		organizationDefaultReference?: ThemeReference;
		workspaceSelectionLocked?: boolean;
		scheme?: ThemeScheme;
		canManageWorkspace?: boolean;
		/** Opens the way to bring in a theme made elsewhere. */
		onImport?: () => void;
		/** Saves the choice for the workspace, or follows the organization when `reference` is null. */
		onSelect?: (reference: ThemeReference | null, manifest: ThemeManifest) => Promise<void>;
		/** Shows a theme on the page without saving it, or takes it off again. */
		onTry?: (manifest: ThemeManifest | null) => void;
	}

	let {
		organizationThemes = [],
		selectedReference = DEFAULT_THEME_REFERENCE,
		workspaceReference,
		organizationDefaultReference = DEFAULT_THEME_REFERENCE,
		workspaceSelectionLocked = false,
		scheme = 'light',
		canManageWorkspace = false,
		onImport,
		onSelect,
		onTry
	}: Props = $props();
	let activeLocale = $state(untrack(getCurrentLocale));
	let actionError = $state('');
	// The choice being saved. It counts as chosen at once, and a newer one waits its turn.
	let choosing = $state.raw<ThemeChoice | null>(null);
	let next: ThemeChoice | null = null;
	let trying = $state.raw<ThemeChoice | null>(null);
	let aimed: ThemeChoice | null = null;
	let tryTimer: ReturnType<typeof setTimeout> | undefined;
	let library = $state<HTMLElement>();

	const chosenReference = $derived(choosing?.reference ?? selectedReference);
	// A built-in theme is a style in a colour, on a background tone when the style
	// is tinted. Custom themes carry their own colours, so choosing a style from one
	// starts from the default colour. Other styles show their own tone.
	const selectedParts = $derived(builtInThemeParts(chosenReference));
	const activeStyle = $derived(selectedParts?.style ?? DEFAULT_THEME_STYLE);
	const activeColor = $derived(selectedParts?.color ?? DEFAULT_THEME_COLOR);
	const activeTone = $derived(selectedParts?.tone);
	// What the page wears right now: the theme being tried, or the chosen one. The check marks,
	// the outlines and the small pages all follow it, so the picker never disagrees with the app.
	const wornReference = $derived(trying?.reference ?? chosenReference);
	const wornParts = $derived(builtInThemeParts(wornReference));
	function builtInChoice(
		label: string,
		style: ThemeStyleId,
		color: ThemeColorId,
		tone?: ThemeToneId
	): ThemeChoice[] {
		const id = builtInThemeId(style, color, tone);
		const item = builtInThemes.find((candidate) => candidate.manifest.id === id);
		return item ? [{ label, reference: item.reference, manifest: item.manifest }] : [];
	}
	function builtInManifest(style: ThemeStyleId, color: ThemeColorId, tone?: ThemeToneId) {
		const id = builtInThemeId(style, color, tone);
		return builtInThemes.find((candidate) => candidate.manifest.id === id)?.manifest;
	}
	// Published organization themes sit beside the styles; drafts stay in Settings, Branding.
	const themeCards = $derived([
		...BUILT_IN_STYLES.flatMap((style) => {
			const chosen = selectedParts?.style === style.id;
			const worn = wornParts?.style === style.id;
			const tone = chosen ? activeTone : undefined;
			// Pointing at a colour repaints every small page, but a card still offers the chosen colour.
			const preview = builtInManifest(
				style.id,
				wornParts?.color ?? activeColor,
				worn ? wornParts?.tone : tone
			);
			return builtInChoice(style.name, style.id, activeColor, tone).map((choice) => ({
				...choice,
				id: style.id,
				preview: preview ?? choice.manifest,
				chosen,
				worn
			}));
		}),
		...organizationThemes
			.filter((item) => item.state !== 'draft')
			.map((item) => ({
				id: themeReferenceKey(item.reference),
				label: item.manifest.name,
				reference: item.reference,
				manifest: item.manifest,
				preview: item.manifest,
				chosen: sameThemeReference(item.reference, chosenReference),
				worn: sameThemeReference(item.reference, wornReference)
			}))
	]);
	const colorOptions = $derived(
		BUILT_IN_COLORS.flatMap((color) =>
			builtInChoice(color.name, activeStyle, color.id, activeTone).map((choice) => ({
				...choice,
				id: color.id,
				swatch: color.schemes[scheme].actionFocal,
				ink: color.schemes[scheme].actionFocalInk
			}))
		)
	);
	// Only a selected built-in style whose background is tinted offers tones.
	const toneOptions = $derived.by(() => {
		const style = BUILT_IN_STYLES.find((item) => item.id === selectedParts?.style);
		if (!style) return [];
		return BUILT_IN_TONES.filter(
			(tone) => style.tone === tone.id || style.tones.some((item) => item.id === tone.id)
		).flatMap((tone) =>
			builtInChoice(tone.name, style.id, activeColor, tone.id).map((choice) => ({
				...choice,
				id: tone.id,
				swatch: choice.manifest.schemes[scheme]?.colors.canvas ?? 'transparent'
			}))
		);
	});
	const pickerDisabled = $derived(!canManageWorkspace || workspaceSelectionLocked || !onSelect);
	onMount(() => onLocaleChange((locale) => (activeLocale = locale)));
	onDestroy(() => {
		next = null;
		clearTimeout(tryTimer);
		if (trying || choosing) onTry?.(null);
	});

	// A short wait on the way in skips themes the pointer only passes over; the longer one on the
	// way out bridges the gap between two cards, so the page never blinks back in between.
	function tryOn(choice: ThemeChoice | null) {
		if (pickerDisabled || choosing) return;
		const target = choice && !sameThemeReference(choice.reference, chosenReference) ? choice : null;
		if (sameThemeReference(aimed?.reference, target?.reference)) return;
		aimed = target;
		clearTimeout(tryTimer);
		tryTimer = setTimeout(
			() => {
				trying = target;
				onTry?.(target?.manifest ?? null);
			},
			target ? 80 : 160
		);
	}

	function stopTrying() {
		clearTimeout(tryTimer);
		aimed = null;
		trying = null;
	}

	function putBack(event: KeyboardEvent) {
		if (event.key !== 'Escape' || (!aimed && !trying)) return;
		event.preventDefault();
		const previewed = trying;
		stopTrying();
		if (previewed) onTry?.(null);
	}

	function pointedElsewhere(event: PointerEvent) {
		if (!aimed || event.pointerType === 'touch') return;
		const choice = event.target instanceof Element && event.target.closest('[role=radio]');
		if (!choice || !library?.contains(choice)) tryOn(null);
	}

	// The page may have moved under a still pointer. A press picks the theme being shown.
	function pick(choice: ThemeChoice, event: MouseEvent) {
		void applyTheme(event.detail > 0 && aimed ? aimed : choice);
	}

	async function applyTheme(choice: ThemeChoice) {
		if (!onSelect || sameThemeReference(choice.reference, chosenReference)) return;
		stopTrying();
		if (choosing) {
			next = choice;
			choosing = choice;
			onTry?.(choice.manifest);
			return;
		}
		actionError = '';
		next = choice;
		try {
			while (next) {
				const saving: ThemeChoice = next;
				next = null;
				choosing = saving;
				// Picking the organization default clears the workspace override so the
				// workspace keeps following the organization.
				const followDefault =
					workspaceReference !== undefined &&
					sameThemeReference(saving.reference, organizationDefaultReference);
				await onSelect(followDefault ? null : saving.reference, saving.manifest);
			}
		} catch (error) {
			next = null;
			actionError = toUserMessage(error, m.theme_library_workspace_change_failed());
		} finally {
			choosing = null;
		}
	}
</script>

<svelte:window onkeydown={putBack} onpointermove={pointedElsewhere} />
<svelte:document onpointerleave={() => tryOn(null)} />

{#key activeLocale}
	<section
		bind:this={library}
		class="space-y-8"
		aria-busy={Boolean(choosing)}
		data-testid="theme-library"
	>
		<div class="space-y-3">
			<div class="flex min-h-6 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
				<h2 id="theme-library-heading" class="text-sm font-medium">{m.brand_font_style()}</h2>
				<p id="theme-library-scope" class="text-sm text-muted-foreground">
					{#if workspaceSelectionLocked}
						{m.theme_error_assignment_locked()}
					{:else if trying}
						{m.theme_library_trying({ name: trying.label })}
					{:else}
						{m.theme_library_scope()}
					{/if}
				</p>
			</div>

			{#if actionError}
				<InlineNotice tone="error" size="compact" message={actionError} />
			{/if}

			<ThemeLibraryBuiltins
				cards={themeCards}
				{scheme}
				disabled={pickerDisabled}
				describedBy="theme-library-scope"
				{onImport}
				onApply={pick}
				onTry={tryOn}
			/>
		</div>

		{#if selectedParts}
			<ThemeLibrarySwatches
				id="color"
				title={m.theme_editor_panel_color()}
				options={colorOptions}
				chosen={selectedParts.color}
				worn={wornParts?.color}
				disabled={pickerDisabled}
				onApply={pick}
				onTry={tryOn}
			/>
		{/if}

		{#if toneOptions.length > 1}
			<ThemeLibrarySwatches
				id="tone"
				title={m.common_background()}
				options={toneOptions}
				chosen={activeTone}
				worn={wornParts?.tone}
				disabled={pickerDisabled}
				onApply={pick}
				onTry={tryOn}
			/>
		{/if}
	</section>
{/key}
