<script lang="ts">
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Slider } from '#lib/components/ui/slider/index.ts';
	import ColorPicker from '#lib/components/color-picker.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import DitherGradient from '#lib/components/dither/dither-gradient.svelte';
	import { convert } from '@asamuzakjp/css-color';
	import { themeAccentHue } from './theme-editor-accent';
	import { themePickerColor } from './theme-editor-color';
	import * as Select from '#lib/components/ui/select/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, type Locale } from '#lib/paraglide/runtime.js';
	import {
		BUNDLED_THEME_FONTS,
		BUNDLED_THEME_FONT_IDS,
		THEME_BORDER_STYLES,
		THEME_CANVAS_TREATMENTS,
		THEME_COMPONENT_RECIPE_OPTIONS,
		THEME_DENSITIES,
		THEME_ICON_PACK_IDS,
		THEME_MOTION_RECIPE_KEYS,
		THEME_TYPOGRAPHY_ROLE_KEYS,
		type ThemeIconPackId,
		type ThemeManifest,
		type ThemeSchemeManifest,
		type ThemeShellTokens,
		type ThemeSpacingTokens,
		type ThemeTypographyRole
	} from '#lib/themes/index.ts';
	import { themeColorGroups, themeComponentGroups } from './theme-editor-fields';
	import {
		themeEditorIconPackLabel,
		themeEditorTokenLabel,
		themeEditorValueLabel
	} from './theme-editor-presenter';
	import type { ThemeEditorSection } from './theme-editor-model';
	import type {
		ThemeMotionUpdater,
		ThemeTypographyUpdater,
		ThemeValueUpdater
	} from './theme-editor-types';

	interface Props {
		panel: ThemeEditorSection | 'icons';
		theme: ThemeManifest;
		manifest: ThemeSchemeManifest;
		onUpdateValue: ThemeValueUpdater;
		onUpdateAccent: (hue: number) => void;
		onUpdateTypography: ThemeTypographyUpdater;
		onUpdateFontFamily: (role: ThemeTypographyRole, family: string) => void;
		onUpdateMotion: ThemeMotionUpdater;
		onUpdateIconPack: (pack: ThemeIconPackId) => void;
		locale?: Locale;
	}

	let {
		panel,
		theme,
		manifest,
		onUpdateValue,
		onUpdateAccent,
		onUpdateTypography,
		onUpdateFontFamily,
		onUpdateMotion,
		onUpdateIconPack,
		locale = getLocale()
	}: Props = $props();
	const colorGroups = $derived(themeColorGroups(locale));
	const componentGroups = $derived(themeComponentGroups(locale));
	const accentHue = $derived(themeAccentHue(manifest));

	function isOption<T extends string>(options: readonly T[], value: string): value is T {
		return options.some((option) => option === value);
	}

	const typographyFields = [
		['size', () => m.theme_editor_size()],
		['lineHeight', () => m.theme_editor_line_height()],
		['tracking', () => m.theme_editor_tracking()]
	] as const;
	const spacingFields = [
		['base', () => m.theme_editor_base_unit()],
		['controlHeight', () => m.theme_editor_control_height()],
		['compactControlHeight', () => m.theme_editor_compact_control_height()],
		['touchTarget', () => m.theme_editor_touch_target()],
		['pageGutter', () => m.theme_editor_page_gutter()],
		['sectionGap', () => m.theme_editor_section_gap()],
		['componentGap', () => m.theme_editor_component_gap()]
	] as const;
	const cornerFields = [
		['radius', () => m.theme_editor_base_radius()],
		['radiusSm', () => m.theme_editor_small_controls()],
		['radiusMd', () => m.theme_editor_controls()],
		['radiusLg', () => m.theme_editor_containers()],
		['radiusMedia', () => m.theme_editor_media()],
		['radiusPill', () => m.theme_editor_pills()],
		['borderWidth', () => m.theme_editor_border_width()]
	] as const;
	const elevationFields = [
		['card', () => m.theme_editor_resting_card()],
		['popover', () => m.theme_editor_popover()],
		['dialog', () => m.theme_editor_dialog()],
		['focalAction', () => m.theme_editor_focal_action()]
	] as const;
	const motionFields = [
		['duration', () => m.theme_editor_duration()],
		['easing', () => m.theme_editor_easing()],
		['distance', () => m.theme_editor_distance()]
	] as const;
	const shellFields = [
		['contentMaxWidth', () => m.theme_editor_content_width()],
		['sidebarWidth', () => m.theme_editor_sidebar_width()],
		['headerHeight', () => m.theme_editor_header_height()],
		['mobileNavigationHeight', () => m.theme_editor_mobile_navigation()]
	] as const;
</script>

{#if panel === 'colors'}
	<div class="space-y-3">
		{#if manifest.components.decoration === 'dither'}
			<section
				class="space-y-3 rounded-[var(--theme-radius-md,var(--radius))] border border-border bg-card p-3"
				aria-label={m.theme_editor_accent_hue()}
			>
				<div class="flex items-center justify-between gap-3">
					<label for="theme-accent-hue" class="text-sm font-semibold"
						>{m.theme_editor_accent_hue()}</label
					>
					<div class="relative h-8 w-20 shrink-0 overflow-hidden rounded border border-border">
						<DitherGradient
							color={manifest.colors.actionFocal}
							baseColor={manifest.colors.canvas}
							direction="right"
						/>
					</div>
				</div>
				<p class="text-xs leading-relaxed text-muted-foreground">
					{m.theme_editor_accent_hue_description()}
				</p>
				<div class="flex items-center gap-3">
					<Slider
						dir="ltr"
						value={accentHue}
						min={0}
						max={359}
						ariaLabel={m.theme_editor_accent_hue()}
						ariaValueText={`${accentHue}°`}
						onValueChange={onUpdateAccent}
						trackClass="bg-[linear-gradient(to_right,#e34b4b,#b6a21a,#46a34c,#21a6ae,#5972d9,#be56c5,#e34b4b)]"
						rangeClass="hidden"
					/>
					<Input
						id="theme-accent-hue"
						type="number"
						min="0"
						max="359"
						step="1"
						value={accentHue}
						class="w-20 shrink-0 tabular-nums"
						oninput={(event) => {
							const value = event.currentTarget.valueAsNumber;
							if (Number.isFinite(value) && value >= 0 && value <= 359) onUpdateAccent(value);
						}}
					/>
				</div>
			</section>
		{/if}
		{#each colorGroups as group (group.id)}
			<Disclosure
				summary={group.label}
				boxed
				class="rounded-[var(--theme-radius-md,var(--radius))] border-border bg-card"
				summaryClass="px-3 py-2"
				data-theme-disclosure
				open={group.id === 'foundation'}
			>
				<div class="px-3 pb-3">
					<p class="mt-1 text-xs leading-relaxed text-muted-foreground">{group.description}</p>
					<div class="mt-3 grid gap-3">
						{#each group.fields as field (field)}
							<div class="grid gap-1.5 text-xs font-medium">
								<label for={`theme-color-${field}`}>{themeEditorTokenLabel(field, locale)}</label>
								<span class="flex items-center gap-2">
									<ColorPicker
										label={m.brand_choose_color({ name: themeEditorTokenLabel(field, locale) })}
										value={convert.colorToHex(manifest.colors[field]) ?? '#000000'}
										swatchColor={manifest.colors[field]}
										variant="swatch"
										live={false}
										onChange={(value) =>
											onUpdateValue(
												'colors',
												field,
												themePickerColor(manifest.colors[field], value)
											)}
									/>
									<Input
										id={`theme-color-${field}`}
										value={manifest.colors[field]}
										oninput={(event) => onUpdateValue('colors', field, event.currentTarget.value)}
										class="font-mono"
									/>
								</span>
							</div>
						{/each}
					</div>
				</div>
			</Disclosure>
		{/each}
	</div>
{:else if panel === 'typography'}
	<div class="space-y-3">
		{#each THEME_TYPOGRAPHY_ROLE_KEYS as role (role)}
			{@const uploadedWeights = theme.fonts
				.filter(
					(font) => font.family === manifest.typography[role].family && font.style === 'normal'
				)
				.map((font) => font.weight)
				.sort((left, right) => left - right)}
			<Disclosure
				summary={themeEditorTokenLabel(role, locale)}
				boxed
				class="rounded-[var(--theme-radius-md,var(--radius))] border-border bg-card"
				summaryClass="px-3 py-2"
				data-theme-disclosure
				open={role === 'body'}
			>
				<div class="px-3 pb-3">
					<div class="mt-3 grid gap-3">
						<label class="grid gap-1.5 text-xs font-medium">
							{m.theme_editor_family()}
							<Select.Root
								value={manifest.typography[role].family}
								onValueChange={(value: string) => value && onUpdateFontFamily(role, value)}
							>
								<Select.Trigger class="w-full">{manifest.typography[role].family}</Select.Trigger>
								<Select.Content>
									{#each BUNDLED_THEME_FONT_IDS as fontID (fontID)}
										{@const bundledFont = BUNDLED_THEME_FONTS[fontID]}
										<Select.Item value={bundledFont.family}>{bundledFont.label}</Select.Item>
									{/each}
									{#each [...new Set(theme.fonts
												.filter((font) => font.style === 'normal')
												.map((font) => font.family))] as family (family)}
										<Select.Item value={family}
											>{m.theme_editor_uploaded_family({ family })}</Select.Item
										>
									{/each}
								</Select.Content>
							</Select.Root>
							<span class="font-normal text-muted-foreground"
								>{manifest.typography[role].fallbacks.join(', ')}</span
							>
						</label>
						<div class="grid grid-cols-2 gap-3">
							<label class="grid gap-1.5 text-xs font-medium">
								{m.theme_editor_weight()}
								{#if uploadedWeights.length > 0}
									<Select.Root
										value={String(manifest.typography[role].weight)}
										onValueChange={(value: string) =>
											value && onUpdateTypography(role, 'weight', Number(value))}
									>
										<Select.Trigger class="w-full"
											>{manifest.typography[role].weight}</Select.Trigger
										>
										<Select.Content>
											{#each uploadedWeights as weight (weight)}
												<Select.Item value={String(weight)}>{weight}</Select.Item>
											{/each}
										</Select.Content>
									</Select.Root>
								{:else}
									<Input
										type="number"
										min="100"
										max="900"
										step="100"
										value={manifest.typography[role].weight}
										oninput={(event) =>
											onUpdateTypography(role, 'weight', Number(event.currentTarget.value))}
									/>
								{/if}
							</label>
							{#each typographyFields as field (field[0])}
								<label class="grid gap-1.5 text-xs font-medium">
									{field[1]()}
									<Input
										value={String(manifest.typography[role][field[0]])}
										oninput={(event) =>
											onUpdateTypography(role, field[0], event.currentTarget.value)}
									/>
								</label>
							{/each}
						</div>
					</div>
				</div>
			</Disclosure>
		{/each}
	</div>
{:else if panel === 'spacing'}
	<div class="space-y-4">
		<label class="grid gap-1.5 text-xs font-medium">
			{m.theme_editor_density()}
			<Select.Root
				value={manifest.spacing.density}
				onValueChange={(value: string) => {
					if (isOption(THEME_DENSITIES, value)) onUpdateValue('spacing', 'density', value);
				}}
			>
				<Select.Trigger class="w-full"
					>{themeEditorValueLabel(manifest.spacing.density, locale)}</Select.Trigger
				>
				<Select.Content>
					{#each THEME_DENSITIES as value (value)}<Select.Item {value}
							>{themeEditorValueLabel(value, locale)}</Select.Item
						>{/each}
				</Select.Content>
			</Select.Root>
		</label>
		{#each spacingFields as field (field[0])}
			<label class="grid gap-1.5 text-xs font-medium">
				{field[1]()}
				<Input
					value={String(manifest.spacing[field[0] as keyof ThemeSpacingTokens])}
					oninput={(event) => onUpdateValue('spacing', field[0], event.currentTarget.value)}
				/>
			</label>
		{/each}
	</div>
{:else if panel === 'shape'}
	<div class="space-y-4">
		{#each cornerFields as field (field[0])}
			<label class="grid gap-1.5 text-xs font-medium">
				{field[1]()}
				<Input
					value={String(manifest.shape[field[0]])}
					oninput={(event) => onUpdateValue('shape', field[0], event.currentTarget.value)}
				/>
			</label>
		{/each}
		<label class="grid gap-1.5 text-xs font-medium">
			{m.theme_editor_border_style()}
			<Select.Root
				value={manifest.shape.borderStyle}
				onValueChange={(value: string) => {
					if (isOption(THEME_BORDER_STYLES, value)) onUpdateValue('shape', 'borderStyle', value);
				}}
			>
				<Select.Trigger class="w-full"
					>{themeEditorValueLabel(manifest.shape.borderStyle, locale)}</Select.Trigger
				>
				<Select.Content>
					{#each THEME_BORDER_STYLES as value (value)}<Select.Item {value}
							>{themeEditorValueLabel(value, locale)}</Select.Item
						>{/each}
				</Select.Content>
			</Select.Root>
		</label>
	</div>
{:else if panel === 'elevation'}
	<div class="space-y-4">
		{#each elevationFields as field (field[0])}
			<label class="grid gap-1.5 text-xs font-medium">
				{field[1]()}
				<Input
					value={String(manifest.elevation[field[0]])}
					oninput={(event) => onUpdateValue('elevation', field[0], event.currentTarget.value)}
				/>
			</label>
		{/each}
	</div>
{:else if panel === 'motion'}
	<div class="space-y-3">
		{#each THEME_MOTION_RECIPE_KEYS as recipe (recipe)}
			<Disclosure
				summary={themeEditorTokenLabel(recipe, locale)}
				boxed
				class="rounded-[var(--theme-radius-md,var(--radius))] border-border bg-card"
				summaryClass="px-3 py-2"
				data-theme-disclosure
				open={recipe === 'press'}
			>
				<div class="px-3 pb-3">
					<div class="mt-3 grid grid-cols-2 gap-3">
						{#each motionFields as field (field[0])}
							<label class="grid gap-1.5 text-xs font-medium">
								{field[1]()}
								<Input
									value={String(manifest.motion[recipe][field[0]])}
									oninput={(event) => onUpdateMotion(recipe, field[0], event.currentTarget.value)}
								/>
							</label>
						{/each}
						<label class="grid gap-1.5 text-xs font-medium">
							{m.theme_editor_opacity()}
							<Input
								type="number"
								min="0"
								max="1"
								step="0.05"
								value={manifest.motion[recipe].opacity}
								oninput={(event) =>
									onUpdateMotion(recipe, 'opacity', Number(event.currentTarget.value))}
							/>
						</label>
					</div>
				</div>
			</Disclosure>
		{/each}
		<p class="text-xs leading-relaxed text-muted-foreground">
			{m.theme_editor_reduced_motion({
				mode: themeEditorValueLabel(manifest.motion.reducedMotion, locale)
			})}
		</p>
	</div>
{:else if panel === 'shell'}
	<div class="space-y-4">
		{#each shellFields as field (field[0])}
			<label class="grid gap-1.5 text-xs font-medium">
				{field[1]()}
				<Input
					value={String(manifest.shell[field[0] as keyof ThemeShellTokens])}
					oninput={(event) => onUpdateValue('shell', field[0], event.currentTarget.value)}
				/>
			</label>
		{/each}
		<label class="grid gap-1.5 text-xs font-medium">
			{m.theme_editor_canvas_treatment()}
			<Select.Root
				value={manifest.shell.canvasTreatment}
				onValueChange={(value: string) => {
					if (isOption(THEME_CANVAS_TREATMENTS, value))
						onUpdateValue('shell', 'canvasTreatment', value);
				}}
			>
				<Select.Trigger class="w-full"
					>{themeEditorValueLabel(manifest.shell.canvasTreatment, locale)}</Select.Trigger
				>
				<Select.Content>
					{#each THEME_CANVAS_TREATMENTS as value (value)}<Select.Item {value}
							>{themeEditorValueLabel(value, locale)}</Select.Item
						>{/each}
				</Select.Content>
			</Select.Root>
		</label>
	</div>
{:else if panel === 'components'}
	<div class="space-y-3">
		{#each componentGroups as group (group.id)}
			<Disclosure
				summary={group.label}
				boxed
				class="rounded-[var(--theme-radius-md,var(--radius))] border-border bg-card"
				summaryClass="px-3 py-2"
				data-theme-disclosure
				open={group.id === 'actions-navigation'}
			>
				<div class="px-3 pb-3">
					<p class="mt-1 text-xs leading-relaxed text-muted-foreground">{group.description}</p>
					<div class="mt-3 grid gap-3">
						{#each group.fields as field (field)}
							<label class="grid gap-1.5 text-xs font-medium">
								{themeEditorTokenLabel(field, locale)}
								<Select.Root
									value={String(manifest.components[field])}
									onValueChange={(value: string) => {
										if (isOption(THEME_COMPONENT_RECIPE_OPTIONS[field], value))
											onUpdateValue('components', field, value);
									}}
								>
									<Select.Trigger class="w-full"
										>{themeEditorValueLabel(manifest.components[field], locale)}</Select.Trigger
									>
									<Select.Content>
										{#each THEME_COMPONENT_RECIPE_OPTIONS[field] as value (value)}
											<Select.Item {value}>{themeEditorValueLabel(value, locale)}</Select.Item>
										{/each}
									</Select.Content>
								</Select.Root>
							</label>
						{/each}
					</div>
				</div>
			</Disclosure>
		{/each}
	</div>
{:else}
	<div class="space-y-4">
		<p class="text-sm leading-relaxed text-muted-foreground">
			{m.theme_editor_icons_description()}
		</p>
		<div class="space-y-2" role="group" aria-label={m.theme_editor_icon_pack()}>
			{#each THEME_ICON_PACK_IDS as pack (pack)}
				<button
					type="button"
					aria-pressed={theme.iconPack === pack}
					class="flex min-h-11 w-full items-center justify-between rounded-[var(--theme-radius-md,var(--radius))] border border-border px-3 text-start text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:border-ring aria-pressed:bg-accent"
					onclick={() => onUpdateIconPack(pack)}
				>
					<span>{themeEditorIconPackLabel(pack, locale)}</span>
					<span class="text-xs text-muted-foreground">{m.theme_editor_complete_pack()}</span>
				</button>
			{/each}
		</div>
	</div>
{/if}
