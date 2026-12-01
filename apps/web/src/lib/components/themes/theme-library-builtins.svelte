<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { cssFontFamily, type ThemeScheme, type ThemeSchemeManifest } from '#lib/themes/index.ts';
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
		{@const preview = thumbnail(item)}
		{@const colors = preview?.colors}
		{@const dithered = preview?.components.button === 'dither'}
		{@const shape = preview?.shape}
		{@const buttonRadius =
			preview?.components.button === 'pill'
				? shape?.radiusPill
				: preview?.components.button === 'precise'
					? shape?.radiusSm
					: `calc(${shape?.radiusSm ?? '0.375rem'} * 0.6)`}
		{@const card = preview?.components.card}
		{@const title = preview?.typography.title}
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
			<div
				class="flex h-28 gap-2 p-2.5"
				style:background={colors?.canvas ?? 'var(--background)'}
				aria-hidden="true"
			>
				<div
					class="flex w-1/4 flex-col gap-1 p-1"
					style:border-radius={`calc(${shape?.radiusSm ?? '0.375rem'} * 0.6)`}
					style:background={colors?.sidebar ?? 'var(--sidebar)'}
				>
					<div class="h-1.5 rounded-full" style:background={colors?.sidebarActive}></div>
					<div class="h-1 w-3/4 rounded-full opacity-30" style:background={colors?.ink}></div>
					<div class="h-1 w-2/3 rounded-full opacity-30" style:background={colors?.ink}></div>
				</div>
				<div
					class="flex min-w-0 flex-1 flex-col justify-between gap-1 border p-1.5"
					style:border-radius={`calc(${shape?.radiusMd ?? '0.5rem'} * 0.6)`}
					style:background={colors?.surface ?? 'var(--card)'}
					style:border-color={card === 'flat' || card === 'lifted'
						? 'transparent'
						: (colors?.border ?? 'var(--border)')}
					style:box-shadow={card === 'lifted' ? preview?.elevation.card : undefined}
				>
					<span
						class="text-sm leading-none"
						style:color={colors?.ink}
						style:font-family={title ? cssFontFamily(title.family, title.fallbacks) : undefined}
						style:font-weight={title?.weight}>Aa</span
					>
					<div class="flex items-end gap-1" style="height: 1.5rem">
						{#each [55, 80, 40, 100] as height, barIndex (barIndex)}
							<div
								class="w-full rounded-[2px]"
								style:height={`${height}%`}
								style:background={barIndex === 2 ? colors?.chart2 : colors?.chart1}
							></div>
						{/each}
					</div>
					<div class="flex gap-1">
						<div class="h-3.5 flex-1" use:ditherSurface={{ kind: 'button' }}>
							<div
								class="relative h-full w-full"
								style:border-radius={buttonRadius}
								data-dither-button={dithered ? 'always' : undefined}
								style:color={colors?.actionFocalInk}
								style:background={colors?.actionFocal}
							></div>
						</div>
						<div class="h-3.5 flex-1" use:ditherSurface={{ kind: 'button' }}>
							<div
								class="relative h-full w-full border"
								style:border-radius={buttonRadius}
								data-dither-button={dithered ? 'always' : undefined}
								style:color={colors?.actionOrdinaryInk}
								style:background={colors?.actionOrdinary}
								style:border-color={colors?.actionOrdinaryBorder}
							></div>
						</div>
					</div>
				</div>
			</div>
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
