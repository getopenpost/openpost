<script lang="ts">
	import { Input } from '#lib/components/ui/input/index.ts';
	import ColorPicker from '#lib/components/color-picker.svelte';
	import * as Select from '#lib/components/ui/select/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';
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
		themeColorIssues,
		themeCorners,
		themeDensity,
		themeFonts,
		themeStyle,
		type ThemeBackgroundId,
		type ThemeColorIssue,
		type ThemeCornerId,
		type ThemeDensity,
		type ThemeManifest,
		type ThemeScheme,
		type ThemeStyleId
	} from '#lib/themes/index.ts';

	/**
	 * The few choices that make a theme: style, brand colour, background,
	 * fonts, corners, spacing and schemes. Each one rewrites every token it
	 * owns in both schemes, so the result always passes the contrast rules.
	 */
	interface Props {
		theme: ThemeManifest;
		disabled?: boolean;
		onApply: (label: string, next: ThemeManifest, coalesceKey?: string) => void;
		onUploadFont?: () => void;
	}

	let { theme, disabled = false, onApply, onUploadFont }: Props = $props();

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

	const issues = $derived(
		theme.supportedSchemes.flatMap((scheme) => {
			const manifest = theme.schemes[scheme];
			return manifest ? themeColorIssues(manifest).map((issue) => ({ scheme, issue })) : [];
		})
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

	function issueMessage({ scheme, issue }: { scheme: ThemeScheme; issue: ThemeColorIssue }) {
		const name = schemeName(scheme);
		const ratio = issue.ratio?.toFixed(1) ?? '';
		const minimum = issue.minimum?.toFixed(1) ?? '';
		switch (issue.check) {
			case 'text-contrast':
				return m.theme_studio_issue_text({ scheme: name, ratio, minimum });
			case 'action-contrast':
				return m.theme_studio_issue_button_text({ scheme: name, ratio, minimum });
			case 'dither-texture':
				return m.theme_studio_issue_texture({ scheme: name });
			case 'focus':
				return m.theme_studio_issue_focus({ scheme: name });
			case 'action-states':
				return m.theme_studio_issue_states({ scheme: name });
			case 'destructive':
				return m.theme_studio_issue_destructive({ scheme: name });
			case 'status':
				return m.theme_studio_issue_status({ scheme: name });
			case 'invalid-color':
				return m.theme_studio_issue_invalid({ scheme: name });
		}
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

<div class="space-y-7" data-testid="theme-essentials">
	<section class="space-y-2.5" aria-labelledby="essentials-style">
		<h3 id="essentials-style" class="text-sm font-semibold">{m.brand_font_style()}</h3>
		<div class="grid grid-cols-2 gap-2" role="radiogroup" aria-labelledby="essentials-style">
			{#each BUILT_IN_STYLES as option (option.id)}
				<button
					type="button"
					role="radio"
					aria-checked={style === option.id}
					{disabled}
					title={option.description}
					class="min-h-11 rounded-[var(--theme-radius-md,var(--radius))] border border-border px-3 py-2 text-start text-sm font-medium transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 aria-checked:border-foreground/70 aria-checked:ring-1 aria-checked:ring-foreground/70"
					onclick={() =>
						onApply(
							m.theme_studio_style_changed({ style: option.name }),
							applyThemeStyle(plain(), option.id as ThemeStyleId)
						)}
				>
					{option.name}
				</button>
			{/each}
		</div>
		{#if style}
			<p class="text-xs leading-relaxed text-muted-foreground">
				{BUILT_IN_STYLES.find((option) => option.id === style)?.description}
			</p>
		{/if}
	</section>

	<section class="space-y-2.5" aria-labelledby="essentials-brand">
		<div>
			<h3 id="essentials-brand" class="text-sm font-semibold">{m.theme_studio_brand_color()}</h3>
			<p class="mt-0.5 text-xs text-muted-foreground">
				{m.theme_studio_brand_color_description()}
			</p>
		</div>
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
					class="size-7 rounded-full border border-border shadow-sm transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none aria-pressed:ring-2 aria-pressed:ring-foreground aria-pressed:ring-offset-2"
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
	</section>

	<section class="space-y-2.5" aria-labelledby="essentials-background">
		<h3 id="essentials-background" class="text-sm font-semibold">{m.common_background()}</h3>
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
	</section>

	<section class="space-y-2.5" aria-labelledby="essentials-fonts">
		<div class="flex items-center justify-between gap-2">
			<h3 id="essentials-fonts" class="text-sm font-semibold">{m.image_editor_fonts()}</h3>
			{#if onUploadFont}
				<Button size="sm" intent="quiet" onclick={onUploadFont} {disabled}
					>{m.brand_upload_font()}</Button
				>
			{/if}
		</div>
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
	</section>

	<section class="space-y-2.5" aria-labelledby="essentials-corners">
		<h3 id="essentials-corners" class="text-sm font-semibold">
			{m.video_editor_paper_corners()}
		</h3>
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
	</section>

	<section class="space-y-2.5" aria-labelledby="essentials-density">
		<h3 id="essentials-density" class="text-sm font-semibold">
			{m.theme_editor_panel_spacing()}
		</h3>
		<div
			class="grid grid-cols-3 gap-1 rounded-[var(--theme-radius-md,var(--radius))] bg-muted p-1"
			role="radiogroup"
			aria-labelledby="essentials-density"
		>
			{#each THEME_DENSITIES as id (id)}
				<button
					type="button"
					role="radio"
					aria-checked={density === id}
					{disabled}
					class="min-h-9 rounded-[var(--theme-radius-sm,var(--radius))] px-2 text-xs font-medium text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm"
					onclick={() => onApply(m.theme_studio_spacing_changed(), applyThemeDensity(plain(), id))}
				>
					{densityLabels[id]()}
				</button>
			{/each}
		</div>
	</section>

	<section class="space-y-2.5" aria-labelledby="essentials-schemes">
		<div>
			<h3 id="essentials-schemes" class="text-sm font-semibold">{m.theme_studio_schemes()}</h3>
			<p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">
				{m.theme_studio_schemes_description()}
			</p>
		</div>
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
	</section>

	<section class="space-y-2" aria-labelledby="essentials-readability">
		<h3 id="essentials-readability" class="text-sm font-semibold">
			{m.theme_studio_readability()}
		</h3>
		{#if issues.length === 0}
			<p class="flex items-center gap-2 text-sm text-muted-foreground" data-readability="pass">
				<span
					class="grid size-5 shrink-0 place-items-center rounded-full bg-success/15 text-success-foreground"
					aria-hidden="true"><ThemeIcon role="check" class="size-3" /></span
				>
				{m.theme_studio_readable()}
			</p>
		{:else}
			<ul class="space-y-1.5 text-sm text-destructive" data-readability="fail">
				{#each issues as entry, index (index)}
					<li>{issueMessage(entry)}</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>
