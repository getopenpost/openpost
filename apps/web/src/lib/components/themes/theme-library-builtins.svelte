<script lang="ts">
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeScheme, ThemeSchemeManifest } from '@openpost/ui/themes/index';
	import ThemeThumbnail from './theme-thumbnail.svelte';
	import { themeReferenceKey, type ThemeReference } from './theme-library-model';
	import type { ThemeLibraryItem } from './theme-library-types';

	/**
	 * Every built-in style, in the current colour, and every published custom
	 * theme as a radio card. Choosing a card applies it to the workspace at
	 * once; the app itself is the preview.
	 */
	interface Props {
		cards: { item: ThemeLibraryItem; label: string; current: boolean }[];
		scheme: ThemeScheme;
		disabled?: boolean;
		describedBy?: string;
		onApply: (reference: ThemeReference) => void;
	}

	let { cards, scheme, disabled = false, describedBy, onApply }: Props = $props();

	const anySelected = $derived(cards.some((card) => card.current));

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
		const next = cards[(index + step + cards.length) % cards.length];
		if (!next) return;
		event.currentTarget.parentElement
			?.querySelector<HTMLElement>(
				`[data-theme-library-card="${themeReferenceKey(next.item.reference)}"]`
			)
			?.focus();
	}
</script>

<div
	class="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5"
	role="radiogroup"
	aria-labelledby="theme-library-heading"
	aria-describedby={describedBy}
>
	{#each cards as { item, label, current }, index (themeReferenceKey(item.reference))}
		<button
			type="button"
			role="radio"
			aria-checked={current}
			aria-label={label}
			tabindex={current || (index === 0 && !anySelected) ? 0 : -1}
			data-theme-library-card={themeReferenceKey(item.reference)}
			{disabled}
			onclick={() => {
				if (!current) onApply(item.reference);
			}}
			onkeydown={(event) => moveFocus(event, index)}
			class={[
				'group relative overflow-hidden rounded-[var(--theme-radius-lg,var(--radius))] border bg-card text-start transition-[border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed',
				current
					? 'border-foreground/70 ring-1 ring-foreground/70'
					: 'border-border enabled:hover:border-foreground/30'
			]}
		>
			<ThemeThumbnail preview={thumbnail(item)} />
			<div class="flex min-h-10 items-center justify-between gap-2 px-3 py-2">
				<p class="min-w-0 truncate text-sm font-medium">{label}</p>
				{#if current}
					<span
						class="grid size-5 shrink-0 place-items-center rounded-full bg-foreground text-background"
						aria-hidden="true"
					>
						<ThemeIcon role="check" class="size-3" />
					</span>
				{/if}
			</div>
		</button>
	{/each}
</div>
