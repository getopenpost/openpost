<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { cssFontFamily, type ThemeSchemeManifest } from '@openpost/ui/themes/index';
	import { loadBundledFontStylesheets } from '#lib/themes/bundled-fonts.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The Posts page in miniature, painted with one scheme's own tokens. Every length is in `em`,
	 * and one `em` is a fixed share of the width, so the picture keeps its shape at any size.
	 * Decorative only.
	 */
	interface Props {
		preview: ThemeSchemeManifest | undefined;
	}

	let { preview }: Props = $props();

	const colors = $derived(preview?.colors);
	const shape = $derived(preview?.shape);
	const recipe = $derived(preview?.components);
	const title = $derived(preview?.typography.title);
	const body = $derived(preview?.typography.body);
	$effect(() => {
		const families = [title?.family, body?.family].filter((family): family is string =>
			Boolean(family)
		);
		if (families.length > 0) void loadBundledFontStylesheets(families).catch(() => undefined);
	});
	const small = $derived(`calc(${shape?.radiusSm ?? '0.375rem'} * 0.45)`);
	const buttonRadius = $derived(recipe?.button === 'pill' ? '999px' : small);
	const lifted = $derived(recipe?.card === 'lifted');
	const borderless = $derived(recipe?.card === 'flat' || lifted);
	const ROWS = [
		{ media: 'chart1', width: '62%' },
		{ media: 'chart2', width: '48%' },
		{ media: 'chart3', width: '55%' }
	] as const;
</script>

<div class="@container w-full" aria-hidden="true">
	<div
		class="flex aspect-[8/5] w-full overflow-hidden text-[calc(100cqw/24)] leading-none select-none"
		style:background={colors?.canvas ?? 'var(--background)'}
		style:color={colors?.ink}
		style:font-family={body ? cssFontFamily(body.family, body.fallbacks) : undefined}
	>
		<div
			class="flex w-[6.6em] shrink-0 flex-col gap-[0.5em] border-e p-[0.7em]"
			style:background={colors?.sidebar ?? 'var(--sidebar)'}
			style:border-color={colors?.sidebarBorder}
			style:color={colors?.sidebarInk}
		>
			<div class="flex items-center gap-[0.4em] pb-[0.1em]">
				<span class="size-[1.1em]" style:background={colors?.brand} style:border-radius={small}
				></span>
				<span class="h-[0.4em] w-[2.6em] rounded-full bg-current opacity-70"></span>
			</div>
			<div
				class="h-[1.6em]"
				use:ditherSurface={{ kind: 'button', enabled: recipe?.button === 'dither' }}
			>
				<div
					class="relative flex h-full w-full items-center justify-center"
					style:border-radius={buttonRadius}
					data-dither-button={recipe?.button === 'dither' ? 'always' : undefined}
					style:color={colors?.actionFocalInk}
					style:background={colors?.actionFocal}
				>
					<span class="h-[0.35em] w-[2.4em] rounded-full bg-current"></span>
				</div>
			</div>
			{#each ['2.4em', '2em', '2.8em', '1.8em'] as width, index (index)}
				<div
					class="flex h-[1.35em] shrink-0 items-center gap-[0.4em] px-[0.4em]"
					style:border-radius={small}
					style:background={index === 0 ? colors?.sidebarActive : undefined}
					style:color={index === 0 ? colors?.sidebarActiveInk : undefined}
				>
					<span class="size-[0.6em] rounded-[0.15em] border-[0.1em] border-current opacity-70"
					></span>
					<span class="h-[0.35em] rounded-full bg-current opacity-55" style:width></span>
				</div>
			{/each}
		</div>
		<div class="flex min-w-0 flex-1 flex-col gap-[0.7em] px-[1.3em] pt-[1.1em]">
			<div class="flex items-center justify-between">
				<span
					class="text-[1.5em]"
					style:font-family={title ? cssFontFamily(title.family, title.fallbacks) : undefined}
					style:font-weight={title?.weight}
					style:letter-spacing={title?.tracking}>{m.common_posts()}</span
				>
				<span
					class="flex h-[1.5em] w-[3.8em] items-center justify-center border"
					style:border-radius={buttonRadius}
					style:color={colors?.actionOrdinaryInk}
					style:background={colors?.actionOrdinary}
					style:border-color={colors?.actionOrdinaryBorder}
				>
					<span class="h-[0.35em] w-[2em] rounded-full bg-current opacity-70"></span>
				</span>
			</div>
			<div
				class="flex flex-col border"
				style:border-radius={`calc(${shape?.radiusLg ?? '0.75rem'} * 0.45)`}
				style:background={colors?.surface ?? 'var(--card)'}
				style:border-color={borderless ? 'transparent' : colors?.border}
				style:box-shadow={lifted ? preview?.elevation.card : undefined}
			>
				{#each ROWS as row, index (row.media)}
					<div
						class={['flex items-center gap-[0.7em] p-[0.65em]', index > 0 && 'border-t']}
						style:border-color={colors?.border}
					>
						<span
							class="size-[1.9em] shrink-0"
							style:border-radius={small}
							style:background={colors?.[row.media]}
						></span>
						<span class="grid min-w-0 flex-1 gap-[0.45em]">
							<span class="h-[0.4em] rounded-full bg-current opacity-80" style:width={row.width}
							></span>
							<span
								class="h-[0.35em] w-[34%] rounded-full"
								style:background={colors?.mutedInk}
								style:opacity="0.6"
							></span>
						</span>
						<span class="h-[0.4em] w-[1.8em] rounded-full" style:background={colors?.link}></span>
					</div>
				{/each}
			</div>
		</div>
	</div>
</div>
