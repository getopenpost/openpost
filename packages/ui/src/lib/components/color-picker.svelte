<script lang="ts">
	import * as Popover from './popover/index.js';
	import { Tip } from './tooltip/index.js';
	import { Input } from './input/index.js';
	import { Button } from './button/index.js';
	import { Slider } from './slider/index.js';
	import { fieldClass, fieldPaddingClass, type FieldSize } from './field-styles.js';
	import { cn } from '../utils.js';
	import { ProtectedIcon, ThemeIcon } from '../themes/icons/index.js';
	import {
		hexToRGB,
		hslToHex,
		hsvToHex,
		normalizeHex,
		parseHexColor,
		rgbToHSL,
		rgbToHSV,
		rgbToHex
	} from '../color.js';
	import type { HSVColor } from '../color.js';
	import ColorArea from './color-area.svelte';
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
	let hsv = $state<HSVColor>({ h: 0, s: 0, v: 100 });
	const channels = $derived.by(() => {
		const { r, g, b } = hexToRGB(hex);
		if (mode === 'rgb')
			return [
				{ letter: 'R', label: 'R', value: r, max: 255, to: (r: number) => rgbToHex({ r, g, b }) },
				{ letter: 'G', label: 'G', value: g, max: 255, to: (g: number) => rgbToHex({ r, g, b }) },
				{ letter: 'B', label: 'B', value: b, max: 255, to: (b: number) => rgbToHex({ r, g, b }) }
			];
		const { s, l } = rgbToHSL({ r, g, b });
		const h = hsv.h;
		return [
			{ letter: 'H', label: m.color_picker_hue(), value: h, max: 360, to: turnTo },
			{
				letter: 'S',
				label: m.color_picker_saturation(),
				value: s,
				max: 100,
				to: (s: number) => hslToHex({ h, s, l })
			},
			{
				letter: 'L',
				label: m.color_picker_lightness(),
				value: l,
				max: 100,
				to: (l: number) => hslToHex({ h, s, l })
			}
		];
	});
	const pickerId = $props.id();
	const hexErrorId = `${pickerId}-hex-error`;
	const supportsEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window;

	function syncDraft(next: string): void {
		hex = normalizeHex(next, hex);
		hexInput = hex.toUpperCase();
		hexInvalid = false;
		const { h, s, v } = rgbToHSV(hexToRGB(hex));
		// Black has no saturation and gray has no hue, so they keep the last ones.
		hsv = { h: s === 0 ? hsv.h : h, s: v === 0 ? hsv.s : s, v };
	}

	function send(commit: boolean): void {
		if (live || commit) onChange(hex);
		if (commit) onCommit?.(hex);
	}

	function change(next: string, commit = false): void {
		syncDraft(next);
		send(commit);
	}

	/** Keeps the exact place in the field, which the rounded hex would shift. */
	function place(next: HSVColor, commit = false): void {
		hsv = next;
		hex = hsvToHex(next);
		hexInput = hex.toUpperCase();
		hexInvalid = false;
		send(commit);
	}

	function turnTo(h: number): string {
		hsv = { ...hsv, h };
		return hsvToHex(hsv);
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

	function numericValue(event: Event & { currentTarget: HTMLInputElement }, max: number): number {
		const next = Number.parseFloat(event.currentTarget.value);
		return Number.isFinite(next) ? Math.max(0, Math.min(max, next)) : Number.NaN;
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
		<div class="grid grid-cols-8 gap-1.5 [@media(pointer:coarse)]:grid-cols-5">
			{#each colors as color (color.id)}
				<Tip label={color.name}>
					{#snippet trigger(tipProps)}
						<button
							{...tipProps}
							type="button"
							class="relative aspect-square overflow-hidden rounded-md ring-1 ring-foreground/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
							style:background={color.value}
							onclick={() => change(color.value, true)}
							aria-label={color.name === color.value
								? color.value
								: `${color.name}: ${color.value}`}
							aria-pressed={normalizeHex(color.value) === hex}
						>
							{#if normalizeHex(color.value) === hex}
								<span
									class="absolute inset-0 m-auto grid size-4 place-items-center rounded-full bg-background text-foreground shadow-sm"
								>
									<ThemeIcon role="check" class="size-3" />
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
			<p class="text-sm font-medium">{label}</p>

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

			<div class="space-y-3">
				<ColorArea
					color={hsv}
					{hex}
					label={`${m.color_picker_saturation()}, ${m.color_picker_lightness()}`}
					oninput={(next) => place(next)}
					oncommit={(next) => place(next, true)}
				/>
				<div class="flex items-center gap-2">
					{#if supportsEyeDropper}
						<Button
							variant="ghost"
							size="icon-xs"
							class="-ms-1 [@media(pointer:coarse)]:size-11"
							onclick={pickFromScreen}
							aria-label={m.color_picker_pick_from_screen()}
						>
							<ProtectedIcon icon="editor-eyedropper" />
						</Button>
					{/if}
					<Slider
						dir="ltr"
						class="flex-1"
						value={Math.round(hsv.h)}
						min={0}
						max={360}
						step={1}
						ariaLabel={m.color_picker_hue()}
						trackClass="[background:linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)]"
						rangeClass="bg-transparent"
						onValueChange={(h) => place({ ...hsv, h })}
						onValueCommit={(h) => place({ ...hsv, h }, true)}
					/>
				</div>
			</div>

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

			<div class="-mt-2 grid grid-cols-3 gap-2" dir="ltr">
				{#each channels as channel (channel.letter)}
					<label class="flex items-center gap-1.5 text-xs text-muted-foreground">
						{channel.letter}
						<Input
							type="text"
							inputmode="numeric"
							value={Math.round(channel.value)}
							size={size === 'xs' ? 'xs' : 'sm'}
							class="min-w-0 flex-1 text-foreground tabular-nums"
							aria-label={channel.label}
							onchange={(event) => {
								const next = numericValue(event, channel.max);
								if (Number.isFinite(next)) change(channel.to(next), true);
								event.currentTarget.value = `${Math.round(channel.value)}`;
							}}
						/>
					</label>
				{/each}
			</div>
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
								const next = numericValue(event, 100);
								if (Number.isFinite(next)) onOpacityChange?.(next);
							}}
						/>
					</div>
				</div>
			{/if}
		</Popover.Content>
	{/if}
</Popover.Root>
