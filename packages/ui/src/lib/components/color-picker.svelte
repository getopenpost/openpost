<script lang="ts">
	import * as Popover from './popover/index.js';
	import { Tip } from './tooltip/index.js';
	import { Input } from './input/index.js';
	import { Button } from './button/index.js';
	import { Slider } from './slider/index.js';
	import { fieldClass, fieldPaddingClass, type FieldSize } from './field-styles.js';
	import { cn } from '../utils.js';
	import { ProtectedIcon, ThemeIcon } from '../themes/icons/index.js';
	import { hslToHex, hexToRGB, normalizeHex, parseHexColor, rgbToHSL, rgbToHex } from '../color.js';
	import type { HSLColor, RGBColor } from '../color.js';
	import { getUiMessages } from '../messages.js';
	import type { OpenPostEyeDropperConstructor } from '../eyedropper.js';
	import { type ColorPickerPreset, useOptionalColorPickerPalette } from './color-picker-context.js';

	const m = getUiMessages();

	let {
		id,
		label,
		value,
		swatchColor,
		disabled = false,
		brandColors,
		recentColors = [],
		variant = 'field',
		size = 'default',
		triggerClass = '',
		live = true,
		opacity = 100,
		onOpacityChange,
		onChange,
		onCommit
	}: {
		id?: string;
		label: string;
		value: string;
		swatchColor?: string;
		disabled?: boolean;
		brandColors?: readonly ColorPickerPreset[];
		recentColors?: readonly string[];
		variant?: 'field' | 'swatch';
		/** Size of the `field` variant, on the shared field scale. */
		size?: FieldSize;
		triggerClass?: string;
		live?: boolean;
		opacity?: number;
		onOpacityChange?: (value: number) => void;
		onChange: (value: string) => void;
		onCommit?: (value: string) => void;
	} = $props();

	const palette = useOptionalColorPickerPalette();
	const resolvedBrandColors = $derived(brandColors ?? palette?.brandColors ?? []);
	const resolvedRecentColors = $derived(
		recentColors.length > 0 ? recentColors : (palette?.recentColors ?? [])
	);
	// Colors already in the design come first, as in Canva; skip ones the brand row repeats.
	const resolvedDocumentColors = $derived.by(() => {
		if (!open) return [];
		const brand = new Set(resolvedBrandColors.map((color) => normalizeHex(color.value)));
		return (palette?.documentColors ?? []).filter((color) => !brand.has(normalizeHex(color)));
	});
	let open = $state(false);
	let mode = $state<'hsl' | 'rgb'>('hsl');
	let hex = $state('#ffffff');
	let hexInput = $state('#FFFFFF');
	let hexInvalid = $state(false);
	let rgb = $state<RGBColor>({ r: 255, g: 255, b: 255 });
	let hsl = $state<HSLColor>({ h: 0, s: 0, l: 100 });
	const pickerId = $props.id();
	const hexErrorId = `${pickerId}-hex-error`;
	const supportsEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window;

	function syncDraft(next: string): void {
		hex = normalizeHex(next, hex);
		hexInput = hex.toUpperCase();
		hexInvalid = false;
		rgb = hexToRGB(hex);
		hsl = rgbToHSL(rgb);
	}

	function change(next: string, commit = false): void {
		syncDraft(next);
		if (live || commit) onChange(hex);
		if (commit) onCommit?.(hex);
	}

	function changeHSL(key: keyof HSLColor, next: number, commit = false): void {
		if (!Number.isFinite(next)) return;
		const maximum = key === 'h' ? 360 : 100;
		hsl = { ...hsl, [key]: Math.max(0, Math.min(maximum, next)) };
		hex = hslToHex(hsl);
		hexInput = hex.toUpperCase();
		hexInvalid = false;
		rgb = hexToRGB(hex);
		if (live || commit) onChange(hex);
		if (commit) onCommit?.(hex);
	}

	function changeRGB(key: keyof RGBColor, next: number, commit = false): void {
		if (!Number.isFinite(next)) return;
		rgb = { ...rgb, [key]: Math.max(0, Math.min(255, next)) };
		hex = rgbToHex(rgb);
		hexInput = hex.toUpperCase();
		hexInvalid = false;
		hsl = rgbToHSL(rgb);
		if (live || commit) onChange(hex);
		if (commit) onCommit?.(hex);
	}

	/** Commits a typed or pasted color; an unreadable value stays in the field, marked invalid. */
	function commitHex(): boolean {
		const parsed = parseHexColor(hexInput);
		if (!parsed) {
			hexInvalid = true;
			return false;
		}
		change(parsed, true);
		return true;
	}

	function numericValue(event: Event): number {
		return event.currentTarget instanceof HTMLInputElement
			? Number(event.currentTarget.value)
			: Number.NaN;
	}

	async function pickFromScreen(): Promise<void> {
		const EyeDropperConstructor: OpenPostEyeDropperConstructor | undefined = window.EyeDropper;
		if (!EyeDropperConstructor) return;
		try {
			const result = await new EyeDropperConstructor().open();
			change(result.sRGBHex, true);
		} catch {
			// Closing the eyedropper leaves the current color unchanged.
		}
	}

	function setOpen(next: boolean): void {
		open = next;
		if (next) syncDraft(value);
	}
</script>

{#snippet swatches(title: string, colors: readonly ColorPickerPreset[])}
	<section class="space-y-1.5">
		<p class="text-xs font-medium text-muted-foreground">{title}</p>
		<div class="grid grid-cols-6 gap-1.5">
			{#each colors as color (color.id)}
				<Tip label={color.name}>
					{#snippet trigger(tipProps)}
						<button
							{...tipProps}
							type="button"
							class="relative aspect-square min-h-9 overflow-hidden rounded-md ring-1 ring-foreground/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
							style:background={color.value}
							onclick={() => change(color.value, true)}
							aria-label={color.name === color.value
								? color.value
								: `${color.name}: ${color.value}`}
							aria-pressed={normalizeHex(color.value) === hex}
						>
							{#if normalizeHex(color.value) === hex}
								<span
									class="absolute inset-0 m-auto grid size-5 place-items-center rounded-full bg-background text-foreground shadow-sm"
								>
									<ThemeIcon role="check" class="size-3.5" />
								</span>
							{/if}
						</button>
					{/snippet}
				</Tip>
			{/each}
		</div>
	</section>
{/snippet}

<Popover.Root {open} onOpenChange={setOpen}>
	<Popover.Trigger>
		{#snippet child({ props })}
			<button
				{...props}
				{id}
				type="button"
				class={variant === 'field'
					? cn(
							fieldClass(size),
							'flex w-full min-w-0 items-stretch overflow-hidden px-0 text-start disabled:opacity-50',
							triggerClass
						)
					: `relative flex size-8 min-w-8 items-center justify-center overflow-hidden rounded-md border border-input bg-background p-1 transition-colors hover:border-foreground/35 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 [@media(pointer:coarse)]:size-11 [@media(pointer:coarse)]:min-w-11 ${triggerClass}`}
				{disabled}
				aria-label={label}
			>
				{#if variant === 'field'}
					<span
						class={cn('shrink-0 border-e border-field-border', size === 'xs' ? 'w-7' : 'w-10')}
						style:background-color={swatchColor ?? normalizeHex(value)}
						style:opacity={opacity / 100}
					></span>
					<span class={cn(
							'min-w-0 flex-1 self-center truncate font-mono uppercase',
							fieldPaddingClass[size]
						)}
						><bdi dir="ltr">{normalizeHex(value)}</bdi></span
					>
				{:else}
					<span
						class="size-full rounded-sm ring-1 ring-foreground/15"
						style:background-color={swatchColor ?? normalizeHex(value)}
						style:opacity={opacity / 100}
					></span>
				{/if}
			</button>
		{/snippet}
	</Popover.Trigger>
	{#if open}
		<Popover.Content
			align="end"
			class="max-h-[min(34rem,calc(100dvh-1rem))] w-[min(18rem,calc(100vw-1rem))] space-y-4 overflow-y-auto p-3"
		>
			<div class="flex items-center justify-between gap-2">
				<p class="font-medium">{label}</p>
				{#if supportsEyeDropper}
					<Button
						variant="ghost"
						size="icon-xs"
						class="[@media(pointer:coarse)]:size-11"
						onclick={pickFromScreen}
						aria-label={m.color_picker_pick_from_screen()}
					>
						<ProtectedIcon icon="editor-eyedropper" />
					</Button>
				{/if}
			</div>

			{#if resolvedDocumentColors.length > 0}
				{@render swatches(
					m.color_picker_document_colors(),
					resolvedDocumentColors.map((color) => ({ id: color, name: color, value: color }))
				)}
			{/if}
			{#if resolvedBrandColors.length > 0}
				{@render swatches(m.color_picker_brand_colors(), resolvedBrandColors)}
			{/if}
			{#if resolvedRecentColors.length > 0}
				{@render swatches(
					m.color_picker_recent_colors(),
					resolvedRecentColors.map((color) => ({ id: color, name: color, value: color }))
				)}
			{/if}

			<div class="grid grid-cols-[1fr_auto] gap-2">
				<Input
					bind:value={hexInput}
					size={size === 'xs' ? 'xs' : 'sm'}
					dir="ltr"
					class="font-mono uppercase"
					aria-label={m.color_picker_hex_color()}
					aria-invalid={hexInvalid || undefined}
					aria-describedby={hexInvalid ? hexErrorId : undefined}
					oninput={() => (hexInvalid = false)}
					onchange={commitHex}
					onkeydown={(event) => {
						if (event.key === 'Enter') {
							event.preventDefault();
							if (commitHex()) event.currentTarget.select();
						}
					}}
				/>
				<div class="flex rounded-md bg-muted p-0.5">
					{#each ['hsl', 'rgb'] as colorMode (colorMode)}
						<button
							type="button"
							class={cn(
								'rounded px-2 text-xs font-medium uppercase focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:h-11',
								size === 'xs' ? 'h-5' : 'h-7',
								mode === colorMode ? 'bg-background shadow-sm' : 'text-muted-foreground'
							)}
							aria-pressed={mode === colorMode}
							onclick={() => (mode = colorMode as 'hsl' | 'rgb')}
						>
							{colorMode}
						</button>
					{/each}
				</div>
			</div>

			{#if hexInvalid}
				<p id={hexErrorId} class="-mt-2 text-xs text-destructive" role="alert">
					{m.color_picker_hex_invalid()}
				</p>
			{/if}

			{#if mode === 'hsl'}
				<div class="space-y-2">
					{#each [[m.color_picker_hue(), 'h', 360], [m.color_picker_saturation(), 's', 100], [m.color_picker_lightness(), 'l', 100]] as [channelLabel, key, max] (key)}
						<div class="grid grid-cols-[1rem_1fr_3rem] items-center gap-2 text-xs">
							<span class="font-medium uppercase">{key}</span>
							<Slider
								dir="ltr"
								value={Math.round(hsl[key as keyof HSLColor])}
								min={0}
								max={max as number}
								step={1}
								ariaLabel={channelLabel as string}
								trackClass={key === 'h'
									? '[background:linear-gradient(90deg,#ef4444,#eab308,#22c55e,#06b6d4,#3b82f6,#a855f7,#ef4444)]'
									: ''}
								rangeClass={key === 'h' ? 'bg-transparent' : ''}
								onValueChange={(next) => changeHSL(key as keyof HSLColor, next)}
								onValueCommit={(next) => changeHSL(key as keyof HSLColor, next, true)}
							/>
							<Input
								type="text"
								inputmode="numeric"
								value={Math.round(hsl[key as keyof HSLColor])}
								size="xs"
								class="text-end tabular-nums"
								aria-label={channelLabel as string}
								onchange={(event) => changeHSL(key as keyof HSLColor, numericValue(event), true)}
							/>
						</div>
					{/each}
				</div>
			{:else}
				<div class="space-y-2">
					{#each [['R', 'r'], ['G', 'g'], ['B', 'b']] as [channelLabel, key] (key)}
						<div class="grid grid-cols-[1rem_1fr_3rem] items-center gap-2 text-xs">
							<span class="font-medium">{channelLabel}</span>
							<Slider
								dir="ltr"
								value={rgb[key as keyof RGBColor]}
								min={0}
								max={255}
								step={1}
								ariaLabel={channelLabel}
								onValueChange={(next) => changeRGB(key as keyof RGBColor, next)}
								onValueCommit={(next) => changeRGB(key as keyof RGBColor, next, true)}
							/>
							<Input
								type="text"
								inputmode="numeric"
								value={Math.round(rgb[key as keyof RGBColor])}
								size="xs"
								class="text-end tabular-nums"
								aria-label={channelLabel}
								onchange={(event) => changeRGB(key as keyof RGBColor, numericValue(event), true)}
							/>
						</div>
					{/each}
				</div>
			{/if}
			{#if onOpacityChange}
				<div class="space-y-2">
					<p class="text-xs font-medium">{m.color_picker_opacity()}</p>
					<div class="grid grid-cols-[1fr_4rem] items-center gap-2">
						<Slider
							dir="ltr"
							value={opacity}
							min={0}
							max={100}
							step={1}
							ariaLabel={m.color_picker_opacity()}
							onValueChange={onOpacityChange}
						/>
						<Input
							type="number"
							min={0}
							max={100}
							value={opacity}
							aria-label={`${m.color_picker_opacity()} (%)`}
							onchange={(event) => {
								const next = numericValue(event);
								if (Number.isFinite(next)) onOpacityChange?.(Math.max(0, Math.min(100, next)));
							}}
						/>
					</div>
				</div>
			{/if}
		</Popover.Content>
	{/if}
</Popover.Root>
