<!--
	Caption style on the editor kit, shared by the Speech panel's Captions section and the
	inspector when a caption layer is selected. Preset, line layout and karaoke go through the
	`captions.style` command (agents use the same one); font, size, colors and outline are
	inspector fields written as one undo entry per gesture.
-->
<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import {
		ColorRow,
		ControlRow,
		NumberControl,
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import EditorFontPicker from '#lib/components/editor-font-picker.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import {
		numberFieldGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { updateItemProperties } from '#lib/video-editor/timeline/actions/items.ts';
	import { execute } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import {
		CAPTION_STYLE_PRESETS,
		detectActiveCaptionPreset,
		type CaptionStylePresetId
	} from '#lib/video-editor/typography/caption-style-presets.ts';
	import { captionStylePresetLabel } from '#lib/video-editor/typography/caption-style-i18n.ts';
	import { loadBundledFontStylesheets } from '#lib/themes/bundled-fonts.ts';

	let {
		layers,
		variant,
		onedit
	}: {
		/** Caption layers the controls write; the first one shows its values. */
		layers: readonly TimelineItem[];
		variant: 'panel' | 'inspector';
		onedit: () => void;
	} = $props();

	const live = $derived(
		layers
			.map((layer) => timelineStore.itemById.get(layer.id))
			.filter((layer): layer is TimelineItem => layer !== undefined)
	);
	const primary = $derived(live[0]);
	$effect(() => {
		if (!primary) return;
		void loadBundledFontStylesheets(
			CAPTION_STYLE_PRESETS.map((preset) => preset.style.fontFamily)
		).catch(() => undefined);
	});
	const locked = $derived(targetsLocked(live));
	const transcriptSource = $derived(
		primary?.captionSource?.type === 'transcript' ? primary.captionSource : undefined
	);
	const activePreset = $derived(
		primary
			? (detectActiveCaptionPreset(primary, sequenceStore.activeWidth, sequenceStore.activeHeight)
					?.id ?? null)
			: null
	);
	const karaoke = $derived(primary?.captionHighlightMode === 'karaoke');

	const WORDS_PER_LINE = ['auto', '1', '2', '3', '4', '5', '6'] as const;
	const wordsOptions = $derived(
		WORDS_PER_LINE.map((value) => ({
			value,
			label: value === 'auto' ? m.editor_agent_auto() : value
		}))
	);
	const lineOptions = [
		{ value: '1', label: '1' },
		{ value: '2', label: '2' },
		{ value: '3', label: '3' }
	] as const;

	function runStyle(change: Record<string, string | number | null>): void {
		if (locked) return;
		void editorCommands
			.invoke('captions.style', { itemIds: live.map((layer) => layer.id), ...change })
			.then((result) => {
				if (result.ok) onedit();
			});
	}

	function commitAll(patch: Partial<TimelineItem>): void {
		if (locked) return;
		const changed = execute('UPDATE_CAPTION_STYLE', () =>
			live.reduce((any, layer) => updateItemProperties(layer.id, patch) || any, false)
		);
		if (changed) onedit();
	}

	const targets = { items: () => live, onedit: () => onedit() };
	const sizeGesture = numberFieldGesture(
		targets,
		'UPDATE_CAPTION_STYLE',
		'fontSize',
		(value) => Math.min(500, Math.max(8, Math.round(value))),
		60
	);
	const strokeGesture = numberFieldGesture(
		targets,
		'UPDATE_CAPTION_STYLE',
		'strokeWidth',
		(value) => Math.min(30, Math.max(0, value)),
		0
	);
	const lineHeightGesture = numberFieldGesture(
		targets,
		'UPDATE_CAPTION_STYLE',
		'lineHeight',
		(value) => Math.min(4, Math.max(0.5, value)),
		1.25
	);

	function presetPreviewStyle(id: CaptionStylePresetId): string {
		const style = CAPTION_STYLE_PRESETS.find((preset) => preset.id === id)!.style;
		const stroke = style.strokeWidth
			? `-webkit-text-stroke: ${style.strokeWidth / 3}px ${style.strokeColor};`
			: '';
		const shadow = style.textShadow
			? `text-shadow: 0 ${style.textShadow.offsetY / 3}px ${style.textShadow.blur / 3}px ${style.textShadow.color};`
			: '';
		const background = style.backgroundColor
			? `background: ${style.backgroundColor}; padding: 0.1rem 0.3rem; border-radius: 0.2rem;`
			: '';
		return `color: ${style.color}; font-family: '${style.fontFamily}', sans-serif; font-weight: ${style.fontWeight}; letter-spacing: ${style.letterSpacing}px; ${stroke}${shadow}${background}`;
	}
</script>

{#snippet alignLeft()}<ProtectedIcon icon="editor-align-left" class="size-3.5" />{/snippet}
{#snippet alignCenter()}<ProtectedIcon
		icon="editor-align-center-horizontal"
		class="size-3.5"
	/>{/snippet}
{#snippet alignRight()}<ProtectedIcon icon="editor-align-right" class="size-3.5" />{/snippet}

{#if primary}
	<div class="flex min-w-0 flex-col gap-0.5 px-2.5 pb-2" data-caption-style={variant}>
		<div
			class="grid grid-cols-3 gap-1.5 py-1"
			role="group"
			aria-label={m.video_editor_caption_presets()}
		>
			{#each CAPTION_STYLE_PRESETS as preset (preset.id)}
				<button
					type="button"
					disabled={locked}
					class="min-w-0 rounded-[var(--editor-radius,5px)] border border-field-border p-1 text-start text-[var(--video-editor-muted)] hover:border-[var(--video-editor-focus-border)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-45 aria-pressed:border-[var(--video-editor-focus)] aria-pressed:text-[var(--video-editor-text)] aria-pressed:shadow-[inset_0_0_0_1px_var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
					aria-pressed={activePreset === preset.id}
					onclick={() => runStyle({ preset: preset.id })}
				>
					<span
						class="grid h-9 place-items-center overflow-hidden rounded-[3px] bg-[var(--video-editor-caption-frame)] px-1 text-center text-xs leading-none"
						aria-hidden="true"
					>
						<span class="truncate" style={presetPreviewStyle(preset.id)}
							>{m.video_editor_caption_preview()}</span
						>
					</span>
					<span class="mt-0.5 block truncate text-xs">{captionStylePresetLabel(preset.id)}</span>
				</button>
			{/each}
		</div>

		{#if variant === 'inspector'}
			<ControlRow label={m.common_font()} disabled={locked}>
				<div class="min-w-0 flex-1">
					<EditorFontPicker
						disabled={locked}
						value={primary.fontFamily ?? 'Inter'}
						onChange={({ family, assetID, weight, style }) =>
							commitAll({
								fontFamily: family,
								fontAssetId: assetID,
								...(weight === undefined ? {} : { fontWeight: weight }),
								...(style === undefined ? {} : { fontStyle: style })
							})}
					/>
				</div>
			</ControlRow>
			<NumberControl
				label={m.video_editor_text_size()}
				disabled={locked}
				value={primary.fontSize ?? 60}
				min={8}
				max={500}
				step={1}
				unit="px"
				slider={false}
				{...sizeGesture}
			/>
			<ControlRow label={m.brand_font_style()} disabled={locked}>
				{#each [{ key: 'bold', on: (primary.fontWeight ?? 600) >= 700, label: m.common_bold(), toggle: () => commitAll( { fontWeight: (primary.fontWeight ?? 600) >= 700 ? 600 : 700 } ) }, { key: 'italic', on: primary.fontStyle === 'italic', label: m.common_italic(), toggle: () => commitAll( { fontStyle: primary.fontStyle === 'italic' ? 'normal' : 'italic' } ) }, { key: 'underline', on: primary.underline === true, label: m.video_editor_text_underline(), toggle: () => commitAll( { underline: !primary.underline } ) }] as toggle (toggle.key)}
					<Tip label={toggle.label}>
						{#snippet trigger(props)}
							<button
								{...props}
								type="button"
								disabled={locked}
								class="h-6 min-w-0 flex-1 truncate rounded-[var(--editor-radius,5px)] border border-field-border px-1.5 text-xs text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-45 aria-pressed:bg-[var(--video-editor-selection)] aria-pressed:text-[var(--video-editor-selection-text)] [@media(pointer:coarse)]:h-11"
								class:font-bold={toggle.key === 'bold'}
								class:italic={toggle.key === 'italic'}
								class:underline={toggle.key === 'underline'}
								aria-pressed={toggle.on}
								aria-label={toggle.label}
								onclick={toggle.toggle}>{toggle.label.slice(0, 1)}</button
							>
						{/snippet}
					</Tip>
				{/each}
			</ControlRow>
			<SegmentedRow
				label={m.common_alignment()}
				disabled={locked}
				value={primary.textAlign ?? 'center'}
				options={[
					{ value: 'left', label: m.video_editor_align_left(), icon: alignLeft },
					{ value: 'center', label: m.video_editor_align_center(), icon: alignCenter },
					{ value: 'right', label: m.video_editor_align_right(), icon: alignRight }
				]}
				onchange={(textAlign) => commitAll({ textAlign })}
			/>
			<ColorRow
				label={m.video_editor_text_color()}
				disabled={locked}
				value={primary.color ?? '#ffffff'}
				oncommit={(color) => commitAll({ color })}
			/>
			<ColorRow
				label={m.video_editor_text_stroke_color()}
				disabled={locked}
				value={primary.strokeColor ?? '#000000'}
				oncommit={(strokeColor) => commitAll({ strokeColor })}
			/>
			<NumberControl
				label={m.common_stroke()}
				disabled={locked}
				value={primary.strokeWidth ?? 0}
				min={0}
				max={30}
				step={0.5}
				unit="px"
				defaultValue={0}
				{...strokeGesture}
			/>
			<NumberControl
				label={m.common_line_height()}
				disabled={locked}
				value={primary.lineHeight ?? 1.25}
				min={0.5}
				max={4}
				step={0.05}
				slider={false}
				{...lineHeightGesture}
			/>
		{/if}

		{#if transcriptSource}
			<SelectRow
				label={m.video_editor_speech_words()}
				tooltip={m.video_editor_speech_words_per_line()}
				disabled={locked}
				value={transcriptSource.wordsPerLine ? String(transcriptSource.wordsPerLine) : 'auto'}
				options={wordsOptions}
				onchange={(value) => runStyle({ wordsPerLine: value === 'auto' ? null : Number(value) })}
			/>
			<SegmentedRow
				label={m.video_editor_text_lines()}
				disabled={locked}
				value={String(transcriptSource.maxLines ?? 2) as '1' | '2' | '3'}
				options={lineOptions}
				onchange={(value) => runStyle({ maxLines: Number(value) })}
			/>
		{/if}
		<SwitchRow
			label={m.video_editor_speech_karaoke()}
			tooltip={m.video_editor_caption_highlight_karaoke_hint()}
			disabled={locked}
			checked={karaoke}
			onchange={(on) => runStyle({ highlight: on ? 'karaoke' : 'normal' })}
		/>
		{#if karaoke}
			<ColorRow
				label={m.video_editor_caption_karaoke_active_color()}
				disabled={locked}
				value={primary.karaokeActiveColor ?? '#FFD400'}
				oncommit={(activeColor) => runStyle({ activeColor })}
			/>
			{#if variant === 'inspector'}
				<SwitchRow
					label={m.video_editor_caption_karaoke_active_background()}
					disabled={locked}
					checked={Boolean(primary.karaokeActiveBackground)}
					onchange={(on) =>
						runStyle({ activeBackground: on ? (primary.karaokeActiveColor ?? '#FFD400') : null })}
				/>
				{#if primary.karaokeActiveBackground}
					<ColorRow
						label={m.video_editor_speech_karaoke_background_color()}
						disabled={locked}
						value={primary.karaokeActiveBackground}
						oncommit={(activeBackground) => runStyle({ activeBackground })}
					/>
				{/if}
			{/if}
		{/if}
	</div>
{/if}
