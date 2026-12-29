<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { parseHexColor } from '@openpost/ui/color';
	import {
		THEME_BACKGROUND_IDS,
		applyThemeBackground,
		applyThemeBrandColor,
		applyThemeCorners,
		applyThemeDensity,
		applyThemeFonts,
		applyThemeSchemes,
		applyThemeStyle,
		themeBackground,
		themeBrandColor,
		themeColorHex,
		themeCorners,
		themeDensity,
		themeFonts,
		themeStyle,
		type ThemeBackgroundId,
		type ThemeCornerId
	} from '@openpost/ui/themes/builder';
	import { BUILT_IN_COLORS } from '@openpost/ui/themes/builtins/colors';
	import { BUILT_IN_STYLES } from '@openpost/ui/themes/builtins/styles';
	import type { ThemeDensity, ThemeIconPackId } from '@openpost/ui/themes/contracts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { cssFontFamily } from '@openpost/ui/themes/index';
	import { loadAllBundledFontStylesheets } from '@openpost/web/lib/themes/bundled-fonts.ts';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import { worn } from '#lib/theme/worn.svelte.ts';
	import { fontOptions } from './fonts.ts';
	import OwnFont from './own-font.svelte';
	import Pick from './pick.svelte';
	import Row from './row.svelte';
	import { shuffled } from './shuffle.ts';
	import Swatch from './swatch.svelte';
	import Tiles from './tiles.svelte';

	const theme = $derived(draft.theme);
	const brand = $derived(themeBrandColor(theme));
	const fonts = $derived(themeFonts(theme));
	const background = $derived(themeBackground(theme));
	const missing = $derived(draft.missingFonts);

	const styles = BUILT_IN_STYLES.map(({ id, name }) => ({ id, name }));
	const looks = $derived(
		new Map(styles.map(({ id }) => [id, applyThemeStyle(theme, id).schemes[worn.scheme]!]))
	);
	const presets = BUILT_IN_COLORS.map(({ id, name, schemes }) => ({
		id,
		name,
		color: themeColorHex(schemes.light.actionFocal)!
	}));
	// These fit the light and the dark one of each.
	const backgroundNames = {
		white: 'Plain',
		'soft-white': 'Soft',
		grey: 'Gray',
		warm: 'Warm',
		cream: 'Cream',
		cool: 'Cool'
	} satisfies Record<ThemeBackgroundId, string>;
	const backgrounds = $derived(
		THEME_BACKGROUND_IDS.map((id) => ({
			id,
			name: backgroundNames[id],
			colors: applyThemeBackground(theme, id).schemes[worn.scheme]!.colors
		}))
	);
	const corners: { id: ThemeCornerId; name: string; radius: number }[] = [
		{ id: 'square', name: 'Square', radius: 0 },
		{ id: 'subtle', name: 'Slight', radius: 4 },
		{ id: 'rounded', name: 'Rounded', radius: 8 },
		{ id: 'round', name: 'Round', radius: 14 }
	];
	const densities: { value: ThemeDensity; label: string }[] = [
		{ value: 'compact', label: 'Compact' },
		{ value: 'comfortable', label: 'Regular' },
		{ value: 'spacious', label: 'Roomy' }
	];
	const packs: { id: ThemeIconPackId; name: string }[] = [
		{ id: 'lucide', name: 'Lucide' },
		{ id: 'tabler', name: 'Tabler' },
		{ id: 'phosphor', name: 'Phosphor' },
		{ id: 'heroicons-outline', name: 'Heroicons outline' },
		{ id: 'heroicons-solid', name: 'Heroicons solid' }
	];
	const modes = [
		{ value: 'both', label: 'Both' },
		{ value: 'light', label: 'Light' },
		{ value: 'dark', label: 'Dark' }
	] as const;
	const mode = $derived(theme.supportedSchemes.length > 1 ? 'both' : theme.supportedSchemes[0]);

	let note = $state('');
	let invalid = $state(false);
	let ownFont = $state(false);

	$effect(() => {
		void loadAllBundledFontStylesheets().catch(() => undefined);
	});

	function told(asked: string, taken: boolean) {
		invalid = false;
		if (!taken) note = 'Nothing can be read on that color, so it stays as it was.';
		else note = brand === asked ? '' : 'Moved to the nearest shade that can be read.';
	}

	function typed(event: Event & { currentTarget: HTMLInputElement }) {
		const color = parseHexColor(event.currentTarget.value);
		if (!color) {
			invalid = true;
			note = 'Enter a hex color, like #AA3800.';
			return;
		}
		told(color, draft.change(applyThemeBrandColor(theme, color)));
		event.currentTarget.value = brand.toUpperCase();
	}
</script>

{#snippet heading(title: string, value = '')}
	<h3 class="flex items-baseline justify-between gap-2 text-sm font-medium">
		{title}<span class="truncate text-xs font-normal text-muted-foreground">{value}</span>
	</h3>
{/snippet}

<div class="@container flex flex-col gap-6 p-4">
	<section class="flex flex-col gap-2.5">
		<div>
			{@render heading('Preset')}
			<p class="text-xs text-muted-foreground">
				Sets fonts, corners, spacing and buttons together. Your color stays.
			</p>
		</div>
		<div class="grid grid-cols-3 gap-2 @max-[16rem]:grid-cols-2 @max-[11rem]:grid-cols-1">
			<Tiles
				label="Preset"
				value={themeStyle(theme)}
				options={styles}
				class="contents"
				onchoose={(id) => draft.change(applyThemeStyle(theme, id))}
			>
				{#snippet tile({ id, name })}
					{@const { colors, typography, shape, components } = looks.get(id)!}
					<span
						class="flex h-14 items-center justify-between px-2.5"
						style:background={colors.canvas}
						style:color={colors.ink}
					>
						<span
							class="text-2xl/none"
							style:font-family={cssFontFamily(typography.title.family, typography.title.fallbacks)}
							style:font-weight={typography.title.weight}
							style:letter-spacing={typography.title.tracking}
						>
							Aa
						</span>
						<span
							class="h-5 w-8 min-w-0"
							style:border-radius={components.button === 'pill' ? '999px' : shape.radiusMd}
							style:background={colors.actionFocal}
							data-dither-button={components.button === 'dither' ? 'always' : undefined}
							use:ditherSurface={{ kind: 'button', enabled: components.button === 'dither' }}
						></span>
					</span>
					<span class="block border-t border-border bg-card px-1.5 py-1.5 text-start wrap-anywhere">
						{name}
					</span>
				{/snippet}
			</Tiles>
			<button
				type="button"
				class="flex flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-border text-xs text-muted-foreground outline-none hover:border-foreground/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				onclick={() => draft.change(shuffled(theme))}
			>
				<ThemeIcon role="sparkles" class="size-4" />Surprise me
			</button>
		</div>
	</section>

	<section class="flex flex-col gap-2.5">
		{@render heading('Color')}
		<div class="flex flex-wrap items-center gap-2">
			<Swatch
				label="Brand color"
				color={brand}
				change={applyThemeBrandColor}
				onchanged={told}
				class="size-9 pointer-coarse:size-11"
			/>
			<Input
				class="w-24 shrink-0 font-mono uppercase"
				dir="ltr"
				aria-invalid={invalid || undefined}
				aria-describedby={note ? 'color-feedback' : undefined}
				oninput={() => {
					invalid = false;
					note = '';
				}}
				onkeydown={(event) => {
					if (event.key === 'Enter') event.currentTarget.blur();
					if (event.key === 'Escape' && event.currentTarget.value !== brand.toUpperCase()) {
						event.stopPropagation();
						event.currentTarget.value = brand.toUpperCase();
						invalid = false;
						note = '';
					}
				}}
				value={brand.toUpperCase()}
				aria-label="Brand color, hex"
				spellcheck="false"
				autocomplete="off"
				onchange={typed}
			/>
			<div
				class="flex flex-1 basis-36 flex-wrap justify-between gap-1 ps-1.5 pointer-coarse:basis-full pointer-coarse:gap-0 pointer-coarse:ps-0"
			>
				{#each presets as preset (preset.id)}
					<Tip label={preset.name}>
						{#snippet trigger(props)}
							<button
								{...props}
								type="button"
								class="grid size-5 place-items-center rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:size-11"
								aria-label={preset.name}
								onclick={() =>
									told(preset.color, draft.change(applyThemeBrandColor(theme, preset.color)))}
							>
								<span
									class="size-5 rounded-full ring-1 ring-foreground/15 ring-inset"
									style:background={preset.color}
								></span>
							</button>
						{/snippet}
					</Tip>
				{/each}
			</div>
		</div>
		{#if note}
			<p id="color-feedback" class="text-xs text-muted-foreground" role="status">{note}</p>
		{/if}
	</section>

	<section class="flex flex-col gap-2.5">
		{@render heading('Background', background && backgroundNames[background])}
		<Tiles
			label="Background"
			value={background}
			options={backgrounds}
			class="grid grid-cols-6 gap-2 @max-[17rem]:grid-cols-3 @max-[9rem]:grid-cols-2 pointer-coarse:gap-1"
			onchoose={(id) => draft.change(applyThemeBackground(theme, id))}
		>
			{#snippet tile({ id })}
				{@const colors = backgrounds.find((option) => option.id === id)?.colors}
				<!-- A card on the page: dark backgrounds are hard to tell apart on their own. -->
				<span class="flex h-9 items-center justify-center" style:background={colors?.canvas}>
					<span
						class="h-5 w-6 rounded-sm border"
						style:background={colors?.surfaceRaised}
						style:border-color={colors?.border}
					></span>
				</span>
			{/snippet}
		</Tiles>
	</section>

	<section class="flex flex-col gap-1">
		{@render heading('Fonts')}
		{#snippet face({ id, name }: { id: string; name: string })}
			<span style:font-family={JSON.stringify(id)}>{name}</span>
		{/snippet}
		<Row label="Titles">
			<Pick
				label="Font for titles"
				class="w-44"
				value={fonts.heading}
				options={fontOptions()}
				option={face}
				onchoose={(heading) => draft.change(applyThemeFonts(theme, { heading }))}
			/>
		</Row>
		<Row label="Text">
			<Pick
				label="Font for text"
				class="w-44"
				value={fonts.body}
				options={fontOptions()}
				option={face}
				onchoose={(body) => draft.change(applyThemeFonts(theme, { body }))}
			/>
		</Row>
		{#if missing.length > 0}
			<p class="py-1 text-xs text-muted-foreground">
				This theme came without the files for {missing.join(' and ')}, so Geist stands in here.
			</p>
		{/if}
		<Button variant="ghost" size="sm" class="-ms-2 self-start" onclick={() => (ownFont = true)}>
			<ThemeIcon role="add" />Add your own
		</Button>
	</section>

	<section class="flex flex-col gap-2.5">
		{@render heading('Corners', corners.find(({ id }) => id === themeCorners(theme))?.name)}
		<Tiles
			label="Corners"
			value={themeCorners(theme)}
			options={corners}
			class="grid grid-cols-4 gap-2 @max-[13rem]:grid-cols-2"
			onchoose={(id) => draft.change(applyThemeCorners(theme, id))}
		>
			{#snippet tile({ id })}
				<span class="grid h-11 place-items-center">
					<span
						class="size-5 border-s-2 border-t-2 border-current"
						style:border-start-start-radius="{corners.find((option) => option.id === id)?.radius}px"
					></span>
				</span>
			{/snippet}
		</Tiles>
	</section>

	<section class="flex flex-col gap-2.5">
		{@render heading('Spacing')}
		<SegmentedControl
			fill
			class="@max-[16rem]:flex-wrap @max-[16rem]:[&>button]:min-w-fit"
			label="Spacing"
			value={themeDensity(theme) ?? ''}
			options={densities}
			onchange={(id) => draft.change(applyThemeDensity(theme, id))}
		/>
	</section>

	<section class="flex flex-col gap-2.5">
		{@render heading('Icons', packs.find(({ id }) => id === theme.iconPack)?.name)}
		<Tiles
			label="Icons"
			value={theme.iconPack}
			options={packs}
			class="grid grid-cols-5 gap-2 @max-[16rem]:grid-cols-3 @max-[11rem]:grid-cols-2"
			onchoose={(iconPack) => draft.change({ ...theme, iconPack })}
		>
			{#snippet tile({ id })}
				<span class="grid h-11 grid-cols-2 place-items-center gap-0.5 px-1.5">
					{#each ['calendar', 'analytics', 'image', 'settings'] as const as role (role)}
						<ThemeIcon {role} pack={id} class="size-3.5" />
					{/each}
				</span>
			{/snippet}
		</Tiles>
	</section>

	<section class="flex flex-col gap-2.5">
		{@render heading('Light and dark')}
		<SegmentedControl
			fill
			class="@max-[16rem]:flex-wrap @max-[16rem]:[&>button]:min-w-fit"
			label="Light and dark"
			value={mode ?? ''}
			options={modes}
			onchange={(id) =>
				draft.change(applyThemeSchemes(theme, id === 'both' ? ['light', 'dark'] : [id]))}
		/>
	</section>
</div>

<OwnFont bind:open={ownFont} />
