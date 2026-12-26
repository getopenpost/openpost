<script lang="ts">
	import ColorPicker from '@openpost/ui/components/color-picker';
	import AppSelect from '#lib/components/app-select.svelte';
	import ImageEditorFontPicker from '#lib/components/editor-font-picker.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { m } from '#lib/paraglide/messages.js';
	import type { Snippet } from 'svelte';
	import { hasRegisteredImageEditorTextFont } from '../fonts';
	import { useImageEditor } from '../editor.svelte';
	import { imageEditorCommand, imageEditorShortcutLabel } from '../commands';
	import IconTooltip from './icon-tooltip.svelte';
	import type { ImageEditorLayer } from '../types';
	import { textGraphemeOffset, textRunStyleAt, type ImageEditorTextEdit } from '../text-runs';
	import { ProtectedIcon, type ProtectedIconRole } from '@openpost/ui/themes/icons/index';

	const editor = useImageEditor();
	const textScopeID = $props.id();
	let { layer: propLayer, children }: { layer?: ImageEditorLayer | null; children?: Snippet } =
		$props();
	let layer = $derived(propLayer === undefined ? (editor.selectedLayers[0] ?? null) : propLayer);
	let layerLocked = $derived(layer ? editor.isLayerLocked(layer.id) : false);
	let textRange = $derived(
		editor.textRange?.pageID === editor.activePageID && editor.textRange.layerID === layer?.id
			? editor.textRange
			: null
	);
	let selectedStyle = $derived(
		layer?.text && textRange ? textRunStyleAt(layer.text, textRange.start) : null
	);
	let brandColors = $derived(editor.brandKit?.colors ?? []);
	let brandFonts = $derived(editor.brandKit?.fonts ?? []);
	let brandTextStyles = $derived(editor.brandKit?.text_styles ?? []);
	let missingFontAsset = $derived(
		layer?.text?.font_asset_id &&
			!brandFonts.some((font) => font.media_id === layer?.text?.font_asset_id) &&
			!hasRegisteredImageEditorTextFont(layer.text)
			? layer.text.font_asset_id
			: ''
	);
	let applicationFeedback = $state('');
	let pendingTextEdit: ImageEditorTextEdit | undefined;
	let compositionStart: number | null = null;
	let compositionEnd: number | null = null;
	let fontWeightOptions = $derived.by(() => {
		const options = [
			[100, m.image_editor_thin()],
			[200, m.image_editor_extra_light()],
			[300, m.image_editor_light()],
			[400, m.common_regular()],
			[500, m.image_editor_medium()],
			[600, m.common_semibold()],
			[700, m.common_bold()],
			[800, m.image_editor_extra_bold()],
			[900, m.image_editor_black()]
		].map(([weight, label]) => ({
			value: String(weight),
			label: `${weight} · ${label}`
		}));
		const selectedWeight = selectedStyle?.font_weight ?? layer?.text?.font_weight;
		if (
			Number.isFinite(selectedWeight) &&
			selectedWeight! >= 1 &&
			selectedWeight! <= 1000 &&
			!options.some((option) => option.value === String(selectedWeight))
		) {
			options.push({
				value: String(selectedWeight),
				label: String(selectedWeight)
			});
			options.sort((left, right) => Number(left.value) - Number(right.value));
		}
		return options;
	});

	const alignments = [
		{ value: 'left', icon: 'editor-text-align-left', label: m.video_editor_align_left },
		{ value: 'center', icon: 'editor-text-align-center', label: m.video_editor_align_center },
		{ value: 'right', icon: 'editor-text-align-right', label: m.video_editor_align_right }
	] as const;
	let italic = $derived((selectedStyle?.font_style ?? layer?.text?.font_style) === 'italic');
	let underline = $derived(Boolean(selectedStyle?.underline ?? layer?.text?.underline));

	function numberValue(event: Event, fallback: number): number {
		// An emptied field is someone about to type a new number, not a zero.
		const typed =
			event.currentTarget instanceof HTMLInputElement ? event.currentTarget.value.trim() : '';
		const value = typed === '' ? Number.NaN : Number(typed);
		return Number.isFinite(value) ? value : fallback;
	}

	function applyTextStyle(styleID: string): void {
		const style = brandTextStyles.find((candidate) => candidate.id === styleID);
		if (!style) return;
		const result = editor.applyBrandTextStyle(style);
		applicationFeedback =
			result.skippedLocked || result.skippedUnsupported
				? m.image_editor_partial_application({
						applied: result.applied,
						locked: result.skippedLocked,
						unsupported: result.skippedUnsupported
					})
				: m.image_editor_applied_to_layers({ count: result.applied });
	}

	function selectTextRange(target: HTMLTextAreaElement): void {
		if (!layer?.text) return;
		editor.setTextRange(
			layer.id,
			textGraphemeOffset(target.value, target.selectionStart),
			textGraphemeOffset(target.value, target.selectionEnd)
		);
	}
</script>

{#snippet toggle(
	label: string,
	icon: ProtectedIconRole,
	pressed: boolean,
	onclick: () => void,
	shortcut = ''
)}
	<IconTooltip {label} {shortcut}>
		{#snippet trigger(props)}
			<Button
				{...props}
				variant={pressed ? 'secondary' : 'ghost'}
				size="icon-xs"
				class="size-7 rounded-sm [@media(pointer:coarse)]:size-11"
				aria-label={label}
				aria-pressed={pressed}
				disabled={!editor.canEdit || layerLocked}
				{onclick}
			>
				<ProtectedIcon {icon} class="size-3.5" />
			</Button>
		{/snippet}
	</IconTooltip>
{/snippet}

{#if layer?.type === 'text' && layer.text}
	<section class="space-y-3">
		{#if brandTextStyles.length > 0}
			<label class="grid gap-1 text-xs">
				<span class="font-medium text-muted-foreground">{m.image_editor_text_styles()}</span>
				<AppSelect
					size="xs"
					value=""
					ariaLabel={m.image_editor_apply_text_style()}
					disabled={!editor.canEdit || layerLocked}
					onValueChange={applyTextStyle}
					options={brandTextStyles.map((style) => ({
						value: style.id,
						label: style.name
					}))}
					placeholder={m.image_editor_choose_text_style()}
					class="w-full"
				/>
			</label>
		{/if}
		{#if missingFontAsset}
			<div class="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs" role="alert">
				<p>{m.image_editor_missing_brand_font()}</p>
				<Button
					variant="outline"
					size="xs"
					class="mt-2"
					disabled={!editor.canEdit || layerLocked}
					onclick={() =>
						editor.updateLayer(layer.id, {
							text: {
								...layer.text!,
								font_family: 'Geist Variable',
								font_asset_id: undefined
							}
						})}
				>
					{m.image_editor_use_fallback_font()}
				</Button>
			</div>
		{/if}
		<label class="grid gap-1 text-xs">
			<span class="font-medium text-muted-foreground">{m.video_editor_tool_text()}</span>
			<Textarea
				size="xs"
				class="min-h-20"
				value={layer.text.text}
				disabled={!editor.canEdit || layerLocked}
				onselect={(event) => selectTextRange(event.currentTarget)}
				onselectionchange={(event) => {
					if (document.activeElement === event.currentTarget) selectTextRange(event.currentTarget);
				}}
				oncompositionstart={(event) => {
					compositionStart = textGraphemeOffset(
						event.currentTarget.value,
						event.currentTarget.selectionStart
					);
					compositionEnd = compositionStart;
				}}
				oncompositionend={() => {
					compositionStart = null;
					compositionEnd = null;
				}}
				onbeforeinput={(event) => {
					const target = event.currentTarget;
					const composing =
						event.inputType === 'insertCompositionText' && compositionStart !== null;
					pendingTextEdit = {
						start: composing
							? compositionStart!
							: textGraphemeOffset(target.value, target.selectionStart),
						end: composing
							? compositionEnd!
							: textGraphemeOffset(target.value, target.selectionEnd),
						inputType: event.inputType,
						previousText: target.value
					};
				}}
				oninput={(event) => {
					editor.updateTextContent(layer.id, event.currentTarget.value, pendingTextEdit);
					if (compositionStart !== null)
						compositionEnd = textGraphemeOffset(
							event.currentTarget.value,
							event.currentTarget.selectionEnd
						);
					pendingTextEdit = undefined;
					selectTextRange(event.currentTarget);
				}}
			/>
		</label>
		{#if textRange}
			<p class="text-xs text-muted-foreground" role="status">
				{m.common_selected({
					count: textRange.end - textRange.start
				})}
			</p>
			<p id={textScopeID} class="sr-only">
				{m.image_editor_text_range_scope()}
			</p>
		{/if}
		<label class="grid gap-1 text-xs">
			<span class="font-medium text-muted-foreground">{m.common_font_family()}</span>
			<ImageEditorFontPicker
				value={layer.text.font_family}
				ariaDescribedby={textRange ? textScopeID : undefined}
				disabled={!editor.canEdit || layerLocked}
				{brandFonts}
				onChange={(font) =>
					editor.updateLayer(layer.id, {
						text: {
							...layer.text!,
							font_family: font.family,
							font_asset_id: font.assetID,
							font_weight: font.weight ?? layer.text!.font_weight,
							font_style: font.style ?? layer.text!.font_style
						}
					})}
			/>
		</label>
		<div class="grid grid-cols-2 gap-2">
			<label class="grid gap-1 text-xs">
				<span class="font-medium text-muted-foreground">{m.video_editor_text_size()}</span>
				<Input
					size="xs"
					type="number"
					aria-describedby={textRange ? textScopeID : undefined}
					min="1"
					step="0.1"
					class="tabular-nums"
					value={layer.text.font_size === undefined
						? undefined
						: Math.round(layer.text.font_size * 10) / 10}
					disabled={!editor.canEdit || layerLocked}
					oninput={(event) =>
						editor.updateLayer(
							layer.id,
							{
								text: {
									...layer.text!,
									font_size: Math.max(1, numberValue(event, layer.text!.font_size))
								}
							},
							`font-size:${layer.id}`
						)}
				/>
			</label>
			<label class="grid gap-1 text-xs">
				<span class="font-medium text-muted-foreground">{m.common_weight()}</span>
				<AppSelect
					size="xs"
					value={String(selectedStyle?.font_weight ?? layer.text.font_weight)}
					ariaLabel={m.common_weight()}
					disabled={!editor.canEdit || layerLocked}
					onValueChange={(value) => editor.updateTextStyle(layer.id, 'font_weight', Number(value))}
					options={fontWeightOptions}
					class="w-full"
				/>
			</label>
		</div>
		<label class="grid gap-1 text-xs">
			<span class="font-medium text-muted-foreground">{m.image_editor_color()}</span>
			<ColorPicker
				size="xs"
				label={m.image_editor_color()}
				value={selectedStyle?.color ?? layer.text.color}
				disabled={!editor.canEdit || layerLocked}
				{brandColors}
				recentColors={editor.recentColors}
				onChange={(value) =>
					editor.updateTextStyle(layer.id, 'color', value, `text-color:${layer.id}`)}
				onCommit={(value) => editor.rememberColor(value)}
			/>
		</label>
		<div class="flex items-center justify-between gap-2">
			<div
				class="inline-flex items-center rounded-md border bg-background p-0.5"
				role="group"
				aria-label={m.common_alignment()}
			>
				{#each alignments as alignment (alignment.value)}
					{@render toggle(
						alignment.label(),
						alignment.icon,
						layer.text?.align === alignment.value,
						() => editor.updateLayer(layer.id, { text: { ...layer.text!, align: alignment.value } })
					)}
				{/each}
			</div>
			<div
				class="inline-flex items-center rounded-md border bg-background p-0.5"
				role="group"
				aria-label={m.brand_font_style()}
			>
				{@render toggle(
					m.common_italic(),
					'editor-text-italic',
					italic,
					() => editor.updateTextStyle(layer.id, 'font_style', italic ? 'normal' : 'italic'),
					imageEditorShortcutLabel(imageEditorCommand('text_italic'))
				)}
				{@render toggle(
					m.video_editor_text_underline(),
					'editor-text-underline',
					underline,
					() => editor.updateTextStyle(layer.id, 'underline', !underline),
					imageEditorShortcutLabel(imageEditorCommand('text_underline'))
				)}
				{@render toggle(
					m.image_editor_strikethrough(),
					'editor-text-strikethrough',
					Boolean(layer.text.strike),
					() =>
						editor.updateLayer(layer.id, { text: { ...layer.text!, strike: !layer.text!.strike } })
				)}
			</div>
		</div>
		{@render children?.()}
		{#if applicationFeedback}
			<p class="rounded-md border bg-muted/40 px-2.5 py-2 text-xs" role="status">
				{applicationFeedback}
			</p>
		{/if}
	</section>
{/if}
