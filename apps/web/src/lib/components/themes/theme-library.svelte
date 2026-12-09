<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { getCurrentLocale, onLocaleChange } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		BUILT_IN_COLORS,
		BUILT_IN_STYLES,
		BUILT_IN_THEMES,
		BUILT_IN_TONES,
		DEFAULT_THEME_COLOR,
		DEFAULT_THEME_STYLE,
		type ThemeColorId,
		type ThemeScheme,
		type ThemeStyleId,
		type ThemeToneId
	} from '#lib/themes/index.ts';
	import { parseThemeExternalErrorMessage } from './theme-editor-presenter';
	import ThemeLibraryBuiltins from './theme-library-builtins.svelte';
	import ThemeLibraryColors from './theme-library-colors.svelte';
	import ThemeLibraryTones from './theme-library-tones.svelte';
	import {
		builtInManifestReference,
		builtInThemeId,
		builtInThemeParts,
		DEFAULT_THEME_REFERENCE,
		sameThemeReference,
		type ThemeReference
	} from './theme-library-model';
	import type { ThemeLibraryItem } from './theme-library-types';

	const localBuiltInThemes: ThemeLibraryItem[] = BUILT_IN_THEMES.map((manifest) => ({
		manifest,
		reference: builtInManifestReference(manifest.id, manifest.revision),
		source: 'builtin',
		state: 'published'
	}));

	interface Props {
		builtInThemes?: ThemeLibraryItem[];
		organizationThemes?: ThemeLibraryItem[];
		selectedReference?: ThemeReference;
		workspaceReference?: ThemeReference;
		organizationDefaultReference?: ThemeReference;
		workspaceSelectionLocked?: boolean;
		scheme?: ThemeScheme;
		canManageOrganization?: boolean;
		canManageWorkspace?: boolean;
		busy?: boolean;
		onSelect?: (reference: ThemeReference) => void | Promise<void>;
		onInherit?: () => void | Promise<void>;
	}

	let {
		builtInThemes = localBuiltInThemes,
		organizationThemes = [],
		selectedReference = DEFAULT_THEME_REFERENCE,
		workspaceReference,
		organizationDefaultReference = DEFAULT_THEME_REFERENCE,
		workspaceSelectionLocked = false,
		scheme = 'light',
		canManageOrganization = false,
		canManageWorkspace = false,
		busy = false,
		onSelect,
		onInherit
	}: Props = $props();
	let activeLocale = $state(untrack(getCurrentLocale));
	let actionError = $state('');
	let pendingAction = $state(false);

	const effectiveBuiltInThemes = $derived(
		builtInThemes.length > 0 ? builtInThemes : localBuiltInThemes
	);
	const publishedOrganizationThemes = $derived(
		organizationThemes.filter((item) => item.state !== 'draft')
	);
	// A built-in theme is a style in a colour, on a background tone when the style
	// is tinted. Custom themes carry their own colours, so choosing a style from one
	// starts from the default colour. Other styles show their own tone.
	const selectedParts = $derived(builtInThemeParts(selectedReference));
	const activeStyle = $derived(selectedParts?.style ?? DEFAULT_THEME_STYLE);
	const activeColor = $derived(selectedParts?.color ?? DEFAULT_THEME_COLOR);
	const activeTone = $derived(selectedParts?.tone);
	function builtInItem(style: ThemeStyleId, color: ThemeColorId, tone?: ThemeToneId) {
		const id = builtInThemeId(style, color, tone);
		return effectiveBuiltInThemes.find((item) => item.manifest.id === id);
	}
	const styleCards = $derived(
		BUILT_IN_STYLES.flatMap((style) => {
			const current = selectedParts?.style === style.id;
			const tone = current && activeTone !== style.tone ? activeTone : undefined;
			const item = builtInItem(style.id, activeColor, tone);
			const toneName = BUILT_IN_TONES.find((option) => option.id === tone)?.name;
			const label = toneName ? `${style.name} · ${toneName}` : style.name;
			return item ? [{ item, label, current }] : [];
		})
	);
	// Published organization themes sit beside the styles; drafts stay in the management list.
	const themeCards = $derived([
		...styleCards,
		...publishedOrganizationThemes.map((item) => ({
			item,
			label: item.manifest.name,
			current: sameThemeReference(item.reference, selectedReference)
		}))
	]);
	const colorOptions = $derived(
		BUILT_IN_COLORS.flatMap((color) => {
			const item = builtInItem(activeStyle, color.id, activeTone);
			return item ? [{ color, reference: item.reference }] : [];
		})
	);
	// Only a selected built-in style whose background is tinted offers tones.
	const toneOptions = $derived(
		BUILT_IN_TONES.flatMap((tone) => {
			const style = BUILT_IN_STYLES.find((item) => item.id === selectedParts?.style);
			if (!style || !(style.tone === tone.id || style.tones.some((item) => item.id === tone.id))) {
				return [];
			}
			const item = builtInItem(style.id, activeColor, tone.id);
			const swatch = item?.manifest.schemes[scheme]?.colors.canvas;
			return item && swatch
				? [{ id: tone.id, name: tone.name, swatch, reference: item.reference }]
				: [];
		})
	);
	const workspaceInherits = $derived(workspaceReference === undefined);
	const libraryBusy = $derived(busy || pendingAction);
	const pickerDisabled = $derived(
		!canManageWorkspace || workspaceSelectionLocked || !onSelect || libraryBusy
	);
	onMount(() => onLocaleChange((locale) => (activeLocale = locale)));

	async function runAction(action: (() => void | Promise<void>) | undefined, fallback: string) {
		if (!action || pendingAction) return;
		pendingAction = true;
		actionError = '';
		try {
			await action();
		} catch (error) {
			actionError = parseThemeExternalErrorMessage(error, fallback);
		} finally {
			pendingAction = false;
		}
	}

	// Picking the organization default clears the workspace override so the
	// workspace keeps following the organization.
	function applyTheme(reference: ThemeReference) {
		const followDefault =
			sameThemeReference(reference, organizationDefaultReference) && !workspaceInherits;
		void runAction(
			followDefault ? onInherit : () => onSelect?.(reference),
			m.theme_library_workspace_change_failed()
		);
	}
</script>

{#key activeLocale}
	<section
		class="space-y-8"
		aria-labelledby="theme-library-heading"
		aria-busy={libraryBusy}
		data-testid="theme-library"
	>
		<div class="space-y-4">
			<div>
				<h2 id="theme-library-heading" class="text-base font-semibold">
					{m.theme_library_heading()}
				</h2>
				<p id="theme-library-scope" class="mt-0.5 text-sm text-muted-foreground">
					{workspaceSelectionLocked ? m.theme_error_assignment_locked() : m.theme_library_scope()}
				</p>
			</div>

			{#if actionError}
				<p
					class="rounded-[var(--theme-radius-md,var(--radius))] border border-destructive/35 bg-destructive/8 px-3 py-2 text-sm text-destructive"
					role="alert"
				>
					{actionError}
				</p>
			{/if}

			<ThemeLibraryBuiltins
				cards={themeCards}
				{scheme}
				disabled={pickerDisabled}
				describedBy="theme-library-scope"
				onApply={applyTheme}
			/>
		</div>

		<ThemeLibraryColors
			options={colorOptions}
			selected={selectedParts?.color}
			{scheme}
			disabled={pickerDisabled || !selectedParts}
			onApply={applyTheme}
		/>

		{#if toneOptions.length > 1}
			<ThemeLibraryTones
				options={toneOptions}
				selected={activeTone}
				disabled={pickerDisabled}
				onApply={applyTheme}
			/>
		{/if}

		{#if canManageOrganization}
			<div
				class="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-6"
				data-testid="theme-studio-entry"
			>
				<div class="min-w-0">
					<p class="text-sm font-medium">{m.theme_studio_title()}</p>
					<p class="mt-0.5 text-sm text-muted-foreground">{m.theme_studio_open_description()}</p>
				</div>
				<Button intent="ordinary" href={resolveAppPath('/themes')}>{m.theme_studio_open()}</Button>
			</div>
		{/if}
	</section>
{/key}
