<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import { Input } from '@openpost/ui/components/input';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import * as Select from '@openpost/ui/components/select';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import ThemeEditorGroup from './theme-editor-group.svelte';
	import ThemeThumbnail from './theme-thumbnail.svelte';
	import {
		BUILT_IN_STYLES,
		BUNDLED_THEME_FONTS,
		BUNDLED_THEME_FONT_IDS,
		THEME_BACKGROUNDS,
		THEME_BACKGROUND_IDS,
		THEME_CORNER_IDS,
		THEME_DENSITIES,
		applyThemeBackground,
		applyThemeBrandColor,
		applyThemeCorners,
		applyThemeDensity,
		applyThemeFonts,
		applyThemeSchemes,
		applyThemeStyle,
		cssFontFamily,
		themeBackground,
		themeBrandColor,
		themeColorHex,
		themeCorners,
		themeDensity,
		themeFonts,
		themeStyle,
		type ThemeBackgroundId,
		type ThemeCornerId,
		type ThemeDensity,
		type ThemeManifest,
		type ThemeScheme,
		type ThemeStyleId
	} from '@openpost/ui/themes/index';

	/**
	 * The few choices that make a theme: style, brand colour, background,
	 * fonts, corners, spacing and schemes. Each one rewrites every token it
	 * owns in both schemes, so the result always passes the contrast rules.
	 */
	interface Props {
		theme: ThemeManifest;
		/** The scheme the preview shows, so the style pictures match it. */
		scheme: ThemeScheme;
		disabled?: boolean;
		onApply: (label: string, next: ThemeManifest, coalesceKey?: string) => void;
		onUploadFont?: () => void;
	}

	let { theme, scheme: shownScheme, disabled = false, onApply, onUploadFont }: Props = $props();

	type Group = 'style' | 'brand' | 'background' | 'fonts' | 'corners' | 'density' | 'schemes';
	let openGroup = $state<Group | null>('style');
	function toggleGroup(group: Group) {
		openGroup = openGroup === group ? null : group;
	}

	const BRAND_PRESETS = [
		'#000000',
		'#1f2937',
		'#2563eb',
		'#7c3aed',
		'#db2777',
		'#dc2626',
		'#ea580c',
		'#ca8a04',
		'#16a34a',
		'#0d9488'
	];

	// The builder clones its input; Svelte state proxies cannot be structured-cloned.
	function plain(): ThemeManifest {
		// SAFETY: the manifest is plain JSON data, so its snapshot has the same shape.
		return $state.snapshot(theme) as ThemeManifest;
	}

	const brand = $derived(themeBrandColor(theme));
	const style = $derived(themeStyle(theme));
	const background = $derived(themeBackground(theme));
	const fonts = $derived(themeFonts(theme));
	const corners = $derived(themeCorners(theme));
	const density = $derived(themeDensity(theme));
	let requestedBrand = $state('');
	let hexDraft = $state('');
	let hexFocused = $state(false);
	let hexInvalid = $state(false);
	let pendingBrand: string | null = null;
	let brandFrame = 0;

	$effect(() => {
		if (!hexFocused) hexDraft = brand;
	});

	const styleName = $derived(BUILT_IN_STYLES.find((option) => option.id === style)?.name);
	// Each style is drawn in this theme's own brand colour.
	const stylePictures = $derived.by(() => {
		if (openGroup !== 'style') return [];
		const current = plain();
		return BUILT_IN_STYLES.map((option) => {
			const manifest = applyThemeStyle(current, option.id);
			return {
				...option,
				picture:
					manifest.schemes[shownScheme] ?? manifest.schemes[manifest.supportedSchemes[0] ?? 'light']
			};
		});
	});

	const adjustedBrand = $derived(
		requestedBrand && requestedBrand.toLowerCase() !== brand.toLowerCase() ? brand : ''
	);

	const fontOptions = $derived([
		...BUNDLED_THEME_FONT_IDS.map((id) => ({
			family: BUNDLED_THEME_FONTS[id].family,
			label: BUNDLED_THEME_FONTS[id].label,
			fallbacks: BUNDLED_THEME_FONTS[id].fallbacks
		})),
		...[...new Set(theme.fonts.map((font) => font.family))].map((family) => ({
			family,
			label: family,
			fallbacks: ['system-ui', 'sans-serif']
		}))
	]);

	const fontNames = $derived(
		[...new Set([fonts.heading, fonts.body])]
			.map((family) => fontOptions.find((option) => option.family === family)?.label ?? family)
			.join(', ')
	);

	const backgroundLabels = {
		white: m.theme_studio_background_white,
		'soft-white': m.theme_studio_background_soft_white,
		grey: m.theme_studio_background_grey,
		warm: m.common_warm,
		cream: m.theme_studio_background_cream,
		cool: m.image_editor_look_cool
	} satisfies Record<ThemeBackgroundId, () => string>;
	const cornerLabels = {
		square: m.media_square,
		subtle: m.theme_value_subtle,
		rounded: m.image_editor_mask_rounded,
		round: m.common_round
	} satisfies Record<ThemeCornerId, () => string>;
	const cornerRadius = {
		square: '1px',
		subtle: '3px',
		rounded: '6px',
		round: '10px'
	} satisfies Record<ThemeCornerId, string>;
	const densityLabels = {
		compact: m.theme_value_compact,
		comfortable: m.theme_value_comfortable,
		spacious: m.theme_value_spacious
	} satisfies Record<ThemeDensity, () => string>;

	function schemeName(scheme: ThemeScheme) {
		return scheme === 'light' ? m.sidebar_appearance_light() : m.common_dark();
	}

	function backgroundSwatch(id: ThemeBackgroundId) {
		const neutrals = THEME_BACKGROUNDS[id];
		const tone = (lightness: number) => `oklch(${lightness} ${neutrals.chroma} ${neutrals.hue})`;
		return {
			canvas: tone(neutrals.canvas),
			surface: tone(neutrals.surface ?? Math.min(1, neutrals.canvas + 0.012))
		};
	}

	// Dragging the picker fires changes on every frame; apply at most once per frame.
	function previewBrand(color: string) {
		pendingBrand = color;
		if (brandFrame) return;
		brandFrame = requestAnimationFrame(() => {
			brandFrame = 0;
			if (pendingBrand) setBrand(pendingBrand);
			pendingBrand = null;
		});
	}

	function setBrand(color: string) {
		const hex = themeColorHex(color);
		if (!hex) return;
		requestedBrand = hex;
		onApply(
			m.theme_studio_brand_color_changed(),
			applyThemeBrandColor(plain(), hex),
			'brand-color'
		);
	}

	function commitHex() {
		const value = hexDraft.trim();
		const hex = themeColorHex(value.startsWith('#') ? value : `#${value}`);
		hexInvalid = !hex;
		if (hex && hex.toLowerCase() !== brand.toLowerCase()) setBrand(hex);
	}

	function toggleScheme(scheme: ThemeScheme) {
		const next = theme.supportedSchemes.includes(scheme)
			? theme.supportedSchemes.filter((candidate) => candidate !== scheme)
			: [...theme.supportedSchemes, scheme];
		if (next.length === 0) return;
		onApply(m.theme_studio_schemes_changed(), applyThemeSchemes(plain(), next));
	}
</script>

<div class="divide-y divide-border border-b border-border" data-testid="theme-essentials">
	<ThemeEditorGroup
		id="style"
		title={m.brand_font_style()}
		value={styleName}
		open={openGroup === 'style'}
		onToggle={() => toggleGroup('style')}
	>
		<div class="grid grid-cols-3 gap-2" role="radiogroup" aria-labelledby="essentials-style">
			{#each stylePictures as option (option.id)}
				<button
					type="button"
					role="radio"
					aria-checked={style === option.id}
					{disabled}
					title={option.description}
					class="overflow-hidden rounded-[var(--theme-radius-md,var(--radius))] border border-border bg-card text-start text-xs font-medium transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 aria-checked:border-foreground/70 aria-checked:ring-1 aria-checked:ring-foreground/70"
					onclick={() =>
						onApply(
							m.theme_studio_style_changed({ style: option.name }),
							applyThemeStyle(plain(), option.id as ThemeStyleId)
						)}
				>
					<ThemeThumbnail preview={option.picture} />
					<span class="block truncate border-t border-border px-2.5 py-2">{option.name}</span>
				</button>
			{/each}
		</div>
		{#if style}
			<p class="text-xs leading-relaxed text-muted-foreground">
				{BUILT_IN_STYLES.find((option) => option.id === style)?.description}
			</p>
		{/if}
	</ThemeEditorGroup>

	<ThemeEditorGroup
		id="brand"
		title={m.theme_studio_brand_color()}
		value={brand.toUpperCase()}
		swatch={brand}
		open={openGroup === 'brand'}
		onToggle={() => toggleGroup('brand')}
	>
		<p class="text-xs text-muted-foreground">
			{m.theme_studio_brand_color_description()}
		</p>
		<div class="flex items-center gap-2">
			<ColorPicker
				label={m.theme_studio_pick_brand_color()}
				value={brand.length === 7 ? brand : '#000000'}
				swatchColor={brand}
				variant="swatch"
				triggerClass="size-11 min-w-11 shrink-0"
				{disabled}
				onChange={previewBrand}
			/>
			<Input
				value={hexDraft}
				aria-label={m.theme_studio_hex_value()}
				aria-invalid={hexInvalid}
				class="h-11 w-32 font-mono uppercase"
				spellcheck={false}
				autocomplete="off"
				{disabled}
				onfocus={() => (hexFocused = true)}
				oninput={(event) => (hexDraft = event.currentTarget.value)}
				onblur={() => {
					hexFocused = false;
					commitHex();
				}}
				onkeydown={(event) => {
					if (event.key === 'Enter') {
						event.preventDefault();
						commitHex();
					}
				}}
			/>
		</div>
		<div class="flex flex-wrap gap-1.5" role="group" aria-label={m.theme_studio_suggested_colors()}>
			{#each BRAND_PRESETS as preset (preset)}
				<button
					type="button"
					class="size-7 rounded-full border border-border shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none aria-pressed:ring-2 aria-pressed:ring-foreground aria-pressed:ring-offset-2"
					style:background={preset}
					aria-label={preset}
					aria-pressed={brand.toLowerCase() === preset}
					{disabled}
					onclick={() => setBrand(preset)}
				></button>
			{/each}
		</div>
		{#if hexInvalid}
			<p class="text-xs text-destructive" role="alert">{m.theme_studio_hex_invalid()}</p>
		{:else if adjustedBrand}
			<p class="text-xs text-muted-foreground" role="status">
				{m.theme_studio_brand_color_adjusted({ color: adjustedBrand.toUpperCase() })}
			</p>
		{/if}
	</ThemeEditorGroup>

	<ThemeEditorGroup
		id="background"
		title={m.common_background()}
		value={background ? backgroundLabels[background]() : m.video_editor_project_preset_custom()}
		open={openGroup === 'background'}
		onToggle={() => toggleGroup('background')}
	>
		<div class="grid grid-cols-3 gap-2" role="radiogroup" aria-labelledby="essentials-background">
			{#each THEME_BACKGROUND_IDS as id (id)}
				{@const swatch = backgroundSwatch(id)}
				<button
					type="button"
					role="radio"
					aria-checked={background === id}
					{disabled}
					class="group overflow-hidden rounded-[var(--theme-radius-md,var(--radius))] border border-border text-start transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 aria-checked:border-foreground/70 aria-checked:ring-1 aria-checked:ring-foreground/70"
					onclick={() =>
						onApply(m.theme_studio_background_changed(), applyThemeBackground(plain(), id))}
				>
					<span class="block h-10 p-1.5" style:background={swatch.canvas} aria-hidden="true">
						<span
							class="block h-full w-3/4 rounded-[3px] border border-black/8"
							style:background={swatch.surface}
						></span>
					</span>
					<span class="block px-2 py-1.5 text-xs font-medium">{backgroundLabels[id]()}</span>
				</button>
			{/each}
		</div>
	</ThemeEditorGroup>

	<ThemeEditorGroup
		id="fonts"
		title={m.image_editor_fonts()}
		value={fontNames}
		open={openGroup === 'fonts'}
		onToggle={() => toggleGroup('fonts')}
	>
		{#each [{ role: 'heading' as const, label: m.theme_studio_headings(), value: fonts.heading }, { role: 'body' as const, label: m.theme_studio_body_text(), value: fonts.body }] as field (field.role)}
			{@const current = fontOptions.find((option) => option.family === field.value)}
			<label class="grid gap-1.5 text-xs font-medium">
				{field.label}
				<Select.Root
					type="single"
					value={field.value}
					{disabled}
					onValueChange={(family) =>
						family &&
						onApply(
							m.theme_editor_typeface_changed(),
							applyThemeFonts(plain(), { [field.role]: family })
						)}
				>
					<Select.Trigger class="w-full" aria-label={field.label}>
						<span
							style:font-family={current
								? cssFontFamily(current.family, current.fallbacks)
								: undefined}>{current?.label ?? field.value}</span
						>
					</Select.Trigger>
					<Select.Content>
						{#each fontOptions as option (option.family)}
							<Select.Item value={option.family}>
								<span style:font-family={cssFontFamily(option.family, option.fallbacks)}
									>{option.label}</span
								>
							</Select.Item>
						{/each}
					</Select.Content>
				</Select.Root>
			</label>
		{/each}
		{#if onUploadFont}
			<Button size="sm" intent="quiet" onclick={onUploadFont} {disabled}
				>{m.brand_upload_font()}</Button
			>
		{/if}
	</ThemeEditorGroup>

	<ThemeEditorGroup
		id="corners"
		title={m.video_editor_paper_corners()}
		value={corners ? cornerLabels[corners]() : m.video_editor_project_preset_custom()}
		open={openGroup === 'corners'}
		onToggle={() => toggleGroup('corners')}
	>
		<div class="grid grid-cols-4 gap-2" role="radiogroup" aria-labelledby="essentials-corners">
			{#each THEME_CORNER_IDS as id (id)}
				<button
					type="button"
					role="radio"
					aria-checked={corners === id}
					{disabled}
					class="flex min-h-16 flex-col items-center justify-center gap-1.5 rounded-[var(--theme-radius-md,var(--radius))] border border-border px-1 py-2 text-xs font-medium transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 aria-checked:border-foreground/70 aria-checked:ring-1 aria-checked:ring-foreground/70"
					onclick={() => onApply(m.theme_studio_corners_changed(), applyThemeCorners(plain(), id))}
				>
					<span
						class="block size-5 border-s-2 border-t-2 border-foreground/70"
						style:border-start-start-radius={cornerRadius[id]}
						aria-hidden="true"
					></span>
					{cornerLabels[id]()}
				</button>
			{/each}
		</div>
	</ThemeEditorGroup>

	<ThemeEditorGroup
		id="density"
		title={m.theme_editor_panel_spacing()}
		value={densityLabels[density]()}
		open={openGroup === 'density'}
		onToggle={() => toggleGroup('density')}
	>
		<div
			{@attach segments}
			class="segments grid grid-cols-3 gap-1 rounded-[var(--theme-radius-md,var(--radius))] bg-muted p-1"
			role="radiogroup"
			aria-labelledby="essentials-density"
		>
			{#each THEME_DENSITIES as id (id)}
				<button
					type="button"
					role="radio"
					aria-checked={density === id}
					{disabled}
					class="min-h-9 rounded-[var(--theme-radius-sm,var(--radius))] px-2 text-xs font-medium text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 aria-checked:text-foreground"
					onclick={() => onApply(m.theme_studio_spacing_changed(), applyThemeDensity(plain(), id))}
				>
					{densityLabels[id]()}
				</button>
			{/each}
		</div>
	</ThemeEditorGroup>

	<ThemeEditorGroup
		id="schemes"
		title={m.theme_studio_schemes()}
		value={theme.supportedSchemes.map(schemeName).join(', ')}
		open={openGroup === 'schemes'}
		onToggle={() => toggleGroup('schemes')}
	>
		<p class="text-xs leading-relaxed text-muted-foreground">
			{m.theme_studio_schemes_description()}
		</p>
		<div class="grid grid-cols-2 gap-2">
			{#each ['light', 'dark'] as const as scheme (scheme)}
				{@const supported = theme.supportedSchemes.includes(scheme)}
				<button
					type="button"
					role="switch"
					aria-checked={supported}
					disabled={disabled || (supported && theme.supportedSchemes.length === 1)}
					class="flex min-h-11 items-center justify-between gap-2 rounded-[var(--theme-radius-md,var(--radius))] border border-border px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60 aria-checked:border-foreground/70"
					onclick={() => toggleScheme(scheme)}
				>
					{schemeName(scheme)}
					<span
						class={[
							'grid size-5 place-items-center rounded-full border',
							supported ? 'border-foreground bg-foreground text-background' : 'border-border'
						]}
						aria-hidden="true"
					>
						{#if supported}<ThemeIcon role="check" class="size-3" />{/if}
					</span>
				</button>
			{/each}
		</div>
	</ThemeEditorGroup>
</div>
