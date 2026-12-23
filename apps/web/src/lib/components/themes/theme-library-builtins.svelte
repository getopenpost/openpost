<script lang="ts">
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeManifest, ThemeScheme } from '@openpost/ui/themes/index';
	import { m } from '#lib/paraglide/messages.js';
	import ThemeThumbnail from './theme-thumbnail.svelte';
	import {
		moveThemeChoiceFocus,
		themeChoiceTryOn,
		themeReferenceKey,
		type ThemeChoice
	} from './theme-library-model';

	/**
	 * Every built-in style, in the current colour, and every published custom theme as a radio
	 * card. Pointing at a card tries it on the app itself; choosing it applies it to the workspace.
	 */
	interface Props {
		cards: (ThemeChoice & {
			id: string;
			/** The small page on the card, in the colour being tried. */
			preview: ThemeManifest;
			/** Saved for the workspace. */
			chosen: boolean;
			/** On the page right now, chosen or only tried. */
			worn: boolean;
		})[];
		scheme: ThemeScheme;
		disabled?: boolean;
		describedBy?: string;
		/** Where someone who may make themes starts a new one. */
		createHref?: string;
		onApply: (choice: ThemeChoice, event: MouseEvent) => void;
		onTry: (choice: ThemeChoice | null) => void;
	}

	let {
		cards,
		scheme,
		disabled = false,
		describedBy,
		createHref,
		onApply,
		onTry
	}: Props = $props();

	const anySelected = $derived(cards.some((card) => card.chosen));

	function thumbnail(manifest: ThemeManifest) {
		return manifest.schemes[scheme] ?? manifest.schemes[manifest.supportedSchemes[0] ?? 'light'];
	}
</script>

<div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
	<div
		class="contents"
		role="radiogroup"
		aria-labelledby="theme-library-heading"
		aria-describedby={describedBy}
	>
		{#each cards as card, index (card.id)}
			<button
				type="button"
				role="radio"
				aria-checked={card.chosen}
				aria-label={card.label}
				tabindex={card.chosen || (index === 0 && !anySelected) ? 0 : -1}
				data-theme-library-card={themeReferenceKey(card.reference)}
				{disabled}
				onclick={(event) => onApply(card, event)}
				onkeydown={moveThemeChoiceFocus}
				{...themeChoiceTryOn(card, onTry)}
				class={[
					'group relative flex flex-col overflow-hidden rounded-[var(--theme-radius-lg,var(--radius))] border bg-card text-start transition-[border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed',
					card.worn ? 'border-foreground/70 ring-1 ring-foreground/70' : 'border-border'
				]}
			>
				<ThemeThumbnail preview={thumbnail(card.preview)} />
				<span
					class="flex h-10 w-full items-center justify-between gap-2 border-t border-border px-3"
				>
					<span class="min-w-0 truncate text-sm font-medium">{card.label}</span>
					{#if card.worn}
						<span
							class="grid size-5 shrink-0 place-items-center rounded-full bg-foreground text-background"
							aria-hidden="true"
						>
							<ThemeIcon role="check" class="size-3" />
						</span>
					{:else if card.chosen}
						<span class="shrink-0 text-xs text-muted-foreground" aria-hidden="true"
							>{m.settings_current()}</span
						>
					{/if}
				</span>
			</button>
		{/each}
	</div>
	{#if createHref}
		<a
			href={createHref}
			class="flex min-h-24 flex-col items-center justify-center gap-2 rounded-[var(--theme-radius-lg,var(--radius))] border border-dashed border-border p-3 text-center text-sm font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
		>
			<ThemeIcon role="add" class="size-5" />
			{m.theme_library_make_own()}
		</a>
	{/if}
</div>
