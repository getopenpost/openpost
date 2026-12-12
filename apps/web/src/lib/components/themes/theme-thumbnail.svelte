<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { cssFontFamily, type ThemeSchemeManifest } from '@openpost/ui/themes/index';

	/** A miniature app window painted with one scheme's tokens. Decorative only. */
	interface Props {
		preview: ThemeSchemeManifest | undefined;
		class?: string;
	}

	let { preview, class: className = 'h-28' }: Props = $props();

	const colors = $derived(preview?.colors);
	const dithered = $derived(preview?.components.button === 'dither');
	const shape = $derived(preview?.shape);
	const buttonRadius = $derived(
		preview?.components.button === 'pill'
			? shape?.radiusPill
			: preview?.components.button === 'precise'
				? shape?.radiusSm
				: `calc(${shape?.radiusSm ?? '0.375rem'} * 0.6)`
	);
	const card = $derived(preview?.components.card);
	const title = $derived(preview?.typography.title);
</script>

<div
	class={['flex gap-2 p-2.5', className]}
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
