<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { Snippet } from 'svelte';
	import EditorFontPicker from '#lib/components/editor-font-picker.svelte';
	import ScrubField from '#lib/components/editor-density/scrub-field.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getTextDirection } from '#lib/paraglide/runtime.js';
	import { useImageEditorCommands } from '../command-context';
	import type { ImageEditorCommandID } from '../commands';
	import { useImageEditor } from '../editor.svelte';
	import { imageEditorPageDimensions } from '../page-dimensions';
	import { placeBesideSelection, selectionScreenBox } from '../selection-box';
	import { textRunStyleAt } from '../text-runs';
	import IconTooltip from './icon-tooltip.svelte';
	import LayerMenuItems from './layer-context-menu-items.svelte';

	/** The few things people change most, beside the layer they selected. */
	let {
		area,
		drawnHeight
	}: {
		area: { width: number; height: number };
		/** The height a layer has on the page now. Text grows past its saved box. */
		drawnHeight: (layerID: string) => number | null;
	} = $props();

	const editor = useImageEditor();
	const commands = useImageEditorCommands();
	let bar = $state({ width: 0, height: 0 });

	const layers = $derived(
		editor.selectedLayers.filter((layer) => layer.visible && !editor.isLayerLocked(layer.id))
	);
	const single = $derived(layers.length === 1 ? layers[0] : null);
	const text = $derived(single?.text ?? null);
	const range = $derived(
		editor.textRange?.pageID === editor.activePageID && editor.textRange.layerID === single?.id
			? editor.textRange
			: null
	);
	const style = $derived(text && range ? { ...text, ...textRunStyleAt(text, range.start) } : text);
	/** On a phone the bar keeps to the top edge, clear of the keyboard and the thumb. */
	const docked = $derived(area.width < 640);
	const position = $derived.by(() => {
		if (docked) return { left: 0, top: 0 };
		const transform = editor.selectedTransform;
		if (!transform || !editor.document || !editor.activePage) return null;
		const height = (text && single && drawnHeight(single.id)) || transform.height;
		const box = selectionScreenBox([{ ...transform, height }], {
			page: imageEditorPageDimensions(editor.document, editor.activePage),
			viewport: area,
			zoom: editor.zoom,
			panX: editor.panX,
			panY: editor.panY
		});
		return box && placeBesideSelection(box, bar, area);
	});
	const nextAlign = { left: 'center', center: 'right', right: 'left' } as const;
	const alignIcon = {
		left: 'editor-text-align-left',
		center: 'editor-text-align-center',
		right: 'editor-text-align-right'
	} as const;
</script>

{#snippet boldGlyph()}<span class="text-sm font-bold" aria-hidden="true">B</span>{/snippet}
{#snippet alignGlyph()}<ProtectedIcon
		icon={alignIcon[text?.align ?? 'left']}
		class="size-4"
	/>{/snippet}
{#snippet copyGlyph()}<ThemeIcon role="copy" class="size-4" />{/snippet}
{#snippet deleteGlyph()}<ThemeIcon role="delete" class="size-4" />{/snippet}

{#snippet iconButton(
	label: string,
	glyph: Snippet,
	onclick: () => void,
	pressed?: boolean,
	shortcut = ''
)}
	<IconTooltip {label} {shortcut} side="top">
		{#snippet trigger(props)}
			<Button
				{...props}
				variant={pressed ? 'secondary' : 'ghost'}
				size="icon-xs"
				class="size-8 shrink-0 [@media(pointer:coarse)]:size-11"
				aria-label={label}
				aria-pressed={pressed}
				{onclick}
			>
				{@render glyph()}
			</Button>
		{/snippet}
	</IconTooltip>
{/snippet}

{#snippet command(id: ImageEditorCommandID)}
	{@const reason = commands?.disabledReason(id)}
	<Tip label={reason ?? ''} disabled={!reason} side="top">
		{#snippet trigger(props)}
			<span {...props} class="inline-flex shrink-0">
				<Button
					variant="ghost"
					size="xs"
					class="h-8 px-2 [@media(pointer:coarse)]:h-11"
					disabled={!commands?.enabled(id)}
					onclick={() => commands?.execute(id)}
				>
					{commands?.label(id)}
				</Button>
			</span>
		{/snippet}
	</Tip>
{/snippet}

{#if editor.canEdit && layers.length > 0 && position}
	<div
		dir={getTextDirection()}
		role="toolbar"
		aria-label={m.image_editor_selection_toolbar()}
		data-testid="image-editor-selection-toolbar"
		class={[
			'absolute z-20 no-scrollbar flex items-center gap-0.5 overflow-x-auto bg-popover p-1 text-popover-foreground',
			docked ? 'w-full border-b' : 'max-w-[calc(100%-1rem)] rounded-lg border shadow-md'
		]}
		class:invisible={bar.width === 0}
		style:left={`${position.left}px`}
		style:top={`${position.top}px`}
		bind:offsetWidth={bar.width}
		bind:offsetHeight={bar.height}
	>
		{#if single && text && style}
			<div class={['shrink-0', docked ? 'w-[4.75rem]' : 'w-32']}>
				<EditorFontPicker
					value={text.font_family}
					brandFonts={editor.brandKit?.fonts ?? []}
					onChange={(font) =>
						editor.updateLayer(single.id, {
							text: {
								...text,
								font_family: font.family,
								font_asset_id: font.assetID,
								font_weight: font.weight ?? text.font_weight,
								font_style: font.style ?? text.font_style
							}
						})}
				/>
			</div>
			<ScrubField
				ariaLabel={m.video_editor_text_size()}
				value={text.font_size}
				min={1}
				max={2000}
				precision={0}
				onValueChange={(size) =>
					editor.updateLayer(
						single.id,
						{ text: { ...text, font_size: size } },
						`font-size:${single.id}`
					)}
			/>
			<ColorPicker
				variant="swatch"
				label={m.image_editor_color()}
				value={style.color}
				brandColors={editor.brandKit?.colors ?? []}
				recentColors={editor.recentColors}
				onChange={(value) =>
					editor.updateTextStyle(single.id, 'color', value, `text-color:${single.id}`)}
				onCommit={(value) => editor.rememberColor(value)}
			/>
			{@render iconButton(
				m.common_bold(),
				boldGlyph,
				() => editor.toggleTextStyle('bold'),
				style.font_weight >= 600,
				commands?.shortcut('text_bold')
			)}
			{@render iconButton(m.common_alignment(), alignGlyph, () =>
				editor.updateLayer(single.id, { text: { ...text, align: nextAlign[text.align] } })
			)}
		{:else if single?.image}
			{@render command('replace_image')}
			{@render command('remove_background')}
			{@render command('tool_crop')}
			{#if !docked}{@render command('fill_page')}{/if}
		{:else if single?.shape}
			<ColorPicker
				variant="swatch"
				label={m.image_editor_color()}
				value={single.shape.fill}
				brandColors={editor.brandKit?.colors ?? []}
				recentColors={editor.recentColors}
				onChange={(fill) =>
					editor.updateLayer(
						single.id,
						{ shape: { ...single.shape!, fill } },
						`shape-fill:${single.id}`
					)}
				onCommit={(value) => editor.rememberColor(value)}
			/>
		{:else if layers.length > 1}
			{@render command('group')}
		{/if}
		<span class="mx-0.5 h-5 w-px shrink-0 bg-border"></span>
		{#if !docked}
			{@render iconButton(m.common_duplicate(), copyGlyph, () => commands?.execute('duplicate'))}
		{/if}
		{@render iconButton(m.common_delete(), deleteGlyph, () => commands?.execute('delete'))}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						variant="ghost"
						size="icon-xs"
						class="size-8 shrink-0 [@media(pointer:coarse)]:size-11"
						aria-label={m.common_more_actions()}
					>
						<ThemeIcon role="more-horizontal" class="size-4" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="end" class="min-w-52">
				<LayerMenuItems kind="dropdown" />
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</div>
{/if}
