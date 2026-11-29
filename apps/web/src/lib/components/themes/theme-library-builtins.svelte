<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { ditherSurface } from '@openpost/dither';
	import type { Locale } from '$lib/paraglide/runtime';
	import type { ThemeScheme, ThemeSchemeManifest } from '$lib/themes';
	import {
		sameThemeReference,
		themeReferenceKey,
		type ThemeReference
	} from './theme-library-model';
	import { themeSchemeLabel } from './theme-editor-presenter';
	import type { ThemeLibraryItem } from './theme-library-types';

	/**
	 * Built-in themes as radio cards. Choosing a card only selects it; the
	 * library header owns the single Apply action and the live preview.
	 */
	interface Props {
		items: ThemeLibraryItem[];
		selectedReference: ThemeReference;
		previewReference: ThemeReference;
		organizationDefaultReference: ThemeReference;
		scheme: ThemeScheme;
		locale: Locale;
		busy?: boolean;
		onChoose: (reference: ThemeReference) => void;
	}

	let {
		items,
		selectedReference,
		previewReference,
		organizationDefaultReference,
		scheme,
		locale,
		busy = false,
		onChoose
	}: Props = $props();

	// The workspace's current theme leads the grid.
	const orderedItems = $derived([
		...items.filter((item) => sameThemeReference(item.reference, selectedReference)),
		...items.filter((item) => !sameThemeReference(item.reference, selectedReference))
	]);

	const anyChosen = $derived(
		items.some((item) => sameThemeReference(item.reference, previewReference))
	);

	function thumbnail(item: ThemeLibraryItem): ThemeSchemeManifest | undefined {
		return (
			item.manifest.schemes[scheme] ?? item.manifest.schemes[item.manifest.supportedSchemes[0]]
		);
	}

	function moveFocus(event: KeyboardEvent & { currentTarget: HTMLElement }, index: number) {
		const rtl = document.documentElement.dir === 'rtl';
		const step =
			event.key === 'ArrowDown' || event.key === (rtl ? 'ArrowLeft' : 'ArrowRight')
				? 1
				: event.key === 'ArrowUp' || event.key === (rtl ? 'ArrowRight' : 'ArrowLeft')
					? -1
					: 0;
		if (!step) return;
		event.preventDefault();
		const next = orderedItems[(index + step + orderedItems.length) % orderedItems.length];
		if (!next) return;
		onChoose(next.reference);
		const group = event.currentTarget.parentElement;
		group?.querySelector<HTMLElement>(`[data-theme-library-card="${next.manifest.id}"]`)?.focus();
	}
</script>

<div class="space-y-4">
	<h3 id="theme-library-builtins-heading" class="font-semibold">
		{m.theme_library_builtins({}, { locale })}
	</h3>
	<div
		class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4"
		role="radiogroup"
		aria-labelledby="theme-library-builtins-heading"
	>
		{#each orderedItems as item, index (themeReferenceKey(item.reference))}
			{@const preview = thumbnail(item)}
			{@const chosen = sameThemeReference(item.reference, previewReference)}
			{@const current = sameThemeReference(item.reference, selectedReference)}
			<button
				type="button"
				role="radio"
				aria-checked={chosen}
				tabindex={chosen || (index === 0 && !anyChosen) ? 0 : -1}
				data-theme-library-card={item.manifest.id}
				disabled={busy}
				onclick={() => onChoose(item.reference)}
				onkeydown={(event) => moveFocus(event, index)}
				class={[
					'group overflow-hidden rounded-[var(--theme-radius-lg,var(--radius))] border bg-card text-start transition-[border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default',
					chosen ? 'border-ring ring-2 ring-ring/25' : 'border-border hover:border-ring/50'
				]}
			>
				<div class="h-20 p-3" style:background={preview?.colors.canvas ?? 'var(--background)'}>
					<div
						class="flex h-full overflow-hidden rounded-md border"
						style:background={preview?.colors.surface ?? 'var(--card)'}
						style:border-color={preview?.colors.border ?? 'var(--border)'}
					>
						<div class="w-1/4" style:background={preview?.colors.sidebar ?? 'var(--sidebar)'}></div>
						<div class="flex flex-1 flex-col justify-between p-2">
							<div
								class="h-1.5 w-3/5 rounded-full"
								style:background={preview?.colors.ink ?? 'var(--foreground)'}
							></div>
							<div class="h-4 w-1/2" use:ditherSurface={{ kind: 'button' }}>
								<div
									class="relative h-full w-full rounded"
									data-dither-button={preview?.components.button === 'dither'
										? 'always'
										: undefined}
									style={`color: ${preview?.colors.actionFocalInk ?? 'var(--primary-foreground)'}; background: ${preview?.colors.actionFocal ?? 'var(--primary)'}`}
								></div>
							</div>
						</div>
					</div>
				</div>
				<div class="flex items-start justify-between gap-2 px-3 py-2.5">
					<div class="min-w-0">
						<p class="truncate text-sm font-semibold">{item.manifest.name}</p>
						<p class="mt-0.5 text-xs text-muted-foreground">
							{item.manifest.supportedSchemes
								.map((value) => themeSchemeLabel(value, locale))
								.join(' + ')}
						</p>
					</div>
					{#if current}
						<span
							class="shrink-0 rounded-[var(--theme-radius-pill,999px)] bg-success/12 px-2 py-0.5 text-xs font-medium text-success-foreground"
							>{m.theme_library_current({}, { locale })}</span
						>
					{:else if sameThemeReference(item.reference, organizationDefaultReference)}
						<span class="shrink-0 text-xs text-muted-foreground"
							>{m.theme_library_default({}, { locale })}</span
						>
					{/if}
				</div>
			</button>
		{/each}
	</div>
</div>
