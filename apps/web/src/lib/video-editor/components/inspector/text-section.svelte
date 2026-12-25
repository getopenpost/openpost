<!--
	Text: content (or one span of a multi-line template at a time), font row,
	labelled colours, alignment, lines and one style chip row that owns stroke
	and shadow. "Create voice from text" and "More styles" live in the header menu.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import {
		ColorRow,
		ControlRow,
		NumberControl,
		Section,
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import EditorFontPicker from '#lib/components/editor-font-picker.svelte';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import {
		animatedPropertyGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import {
		resolveInActiveSequence,
		sharedNumber,
		sharedValue
	} from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import { inspectorView } from '#lib/video-editor/inspector/inspector-view.svelte.ts';
	import { liveTyping } from '#lib/video-editor/inspector/live-typing.ts';
	import type { TextSpan, TimelineItem } from '#lib/video-editor/project/types.ts';
	import { setItemProperties } from '#lib/video-editor/timeline/actions/keyframes.ts';
	import {
		applyTextEffectPreset,
		applyTextStylePreset,
		setTextItemLayout,
		textWriter,
		updateTextSpan,
		type TextEffectPresetId
	} from '#lib/video-editor/timeline/actions/text-layout.ts';
	import { execute } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { compositionControlKey } from '#lib/video-editor/sequences/composition-controls.ts';
	import { defaultTemplateFieldName, textLineLabel } from './template-field-labels';
	import { autoKeyframeStore } from '#lib/video-editor/timeline/stores/auto-keyframe-store.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import {
		getTextItemLayoutMode,
		type TextLayoutMode
	} from '#lib/video-editor/typography/text-layout-drafts.ts';
	import { getTextItemPlainText } from '#lib/video-editor/typography/text-item-spans.ts';
	import { localizedTextStylePresetCopy } from '#lib/video-editor/typography/text-style-preset-copy.ts';

	let {
		items,
		primaryId,
		defaultOpen,
		onedit,
		oncreatevoice,
		onbrowsetextstyles
	}: {
		items: TimelineItem[];
		primaryId: string;
		defaultOpen: boolean;
		onedit: () => void;
		oncreatevoice?: (itemId: string, text: string) => void;
		onbrowsetextstyles?: () => void;
	} = $props();

	const locked = $derived(targetsLocked(items));
	const single = $derived(items.length === 1);
	const primary = $derived(items.find((item) => item.id === primaryId) ?? items[0]!);
	const resolved = $derived(resolveInActiveSequence(items));
	const view = (item: TimelineItem) => resolved.get(item.id) ?? item;
	const spans = $derived(single ? (primary.textSpans ?? []) : []);
	/** Every text opens on its first line, whichever line of the last one was edited. */
	let spanIndex = $derived.by(() => {
		void primaryId;
		return 0;
	});
	const activeSpan = $derived(spans.length > 0 ? Math.min(spanIndex, spans.length - 1) : -1);
	const span = $derived<TextSpan | undefined>(spans[activeSpan]);
	const layout = $derived(single ? getTextItemLayoutMode(primary) : null);
	const speakable = $derived(getTextItemPlainText(primary).trim());

	const WEIGHTS = [
		{ value: '400', label: m.common_regular() },
		{ value: '500', label: m.image_editor_medium() },
		{ value: '600', label: m.common_semibold() },
		{ value: '700', label: m.common_bold() }
	];

	const spanLabel = textLineLabel;

	// Inside a nested sequence, the text being edited (or this line of a template) can become a
	// template field that every placed copy of the sequence overrides.
	const nestedSequence = $derived(sequenceStore.activeSequence);
	const fieldTarget = $derived(
		nestedSequence && single && !primary.timer
			? {
					itemId: primary.id,
					property: 'text.text' as const,
					...(span && { spanIndex: activeSpan })
				}
			: null
	);
	const isTemplateField = $derived(
		!!fieldTarget &&
			(nestedSequence?.compositionControls?.controls ?? []).some(
				(control) =>
					compositionControlKey(control) ===
					compositionControlKey({ ...fieldTarget, targetItemId: fieldTarget.itemId })
			)
	);

	function setTemplateField(on: boolean): void {
		if (!fieldTarget) return;
		const name = defaultTemplateFieldName({
			targetItemId: primary.id,
			targetLabel: primary.label,
			property: 'text.text',
			kind: 'text',
			defaultValue: '',
			...(span && { spanIndex: activeSpan, spanCount: spans.length })
		});
		void editorCommands
			.invoke(
				on ? 'template.addField' : 'template.removeField',
				on ? { ...fieldTarget, name } : fieldTarget
			)
			.then((result) => {
				if (result.ok) onedit();
			});
	}

	/** Static or animated text fields on every selected text clip, as one edit. */
	function commitAll(patch: Partial<TimelineItem>): void {
		if (locked) return;
		let changed = false;
		execute('UPDATE_TEXT_STYLE', () => {
			for (const item of items) {
				changed =
					setItemProperties(
						item.id,
						patch,
						timelineStore.currentFrame,
						() => autoKeyframeStore.recording,
						'UPDATE_TEXT_STYLE'
					) || changed;
			}
		});
		if (changed) onedit();
	}

	/** Span fields when editing one span of a template, otherwise the clip fields. */
	function commitStyle(patch: Partial<TextSpan>): void {
		if (span && activeSpan >= 0) {
			if (updateTextSpan(primary.id, activeSpan, patch)) onedit();
			return;
		}
		commitAll(patch);
	}

	const targets = { items: () => items, onedit: () => onedit() };
	const sizeGesture = animatedPropertyGesture(targets, (value) => ({ fontSize: value }));
	const strokeGesture = animatedPropertyGesture(targets, (value) => ({ strokeWidth: value }));
	const shadowGestures = {
		x: animatedPropertyGesture(targets, (value) => ({ textShadowOffsetX: value })),
		y: animatedPropertyGesture(targets, (value) => ({ textShadowOffsetY: value })),
		blur: animatedPropertyGesture(targets, (value) => ({ textShadowBlur: value }))
	};
	const typing = liveTyping({
		command: 'UPDATE_TEXT_CONTENT',
		begin: () => textWriter(primary.id, span ? activeSpan : undefined),
		onedit: () => onedit()
	});
	/** Text someone just added opens ready to type over. */
	function takeTyping(field: HTMLTextAreaElement): void {
		untrack(() => {
			if (inspectorView.typeOver !== primary.id) return;
			inspectorView.typeOver = null;
			// The command palette takes the focus back until it has closed.
			let tries = 30;
			const take = (): void => {
				field.focus({ preventScroll: true });
				if (document.activeElement === field) field.select();
				else if (field.isConnected && tries-- > 0) requestAnimationFrame(take);
			};
			take();
		});
	}
	const spanSizeGesture = {
		onbegin: () => {},
		oninput: undefined,
		oncommit: (value: number) => commitStyle({ fontSize: Math.round(value) }),
		oncancel: () => {}
	};

	const fontFamily = $derived(
		span?.fontFamily ?? sharedValue(items, (item) => item.fontFamily ?? 'Inter') ?? ''
	);
	const fontWeight = $derived(
		span
			? String(span.fontWeight ?? primary.fontWeight ?? 400)
			: sharedValue(items, (item) => String(view(item).fontWeight ?? 400))
	);
	const fontSize = $derived(
		span
			? (span.fontSize ?? primary.fontSize ?? 60)
			: sharedNumber(items, (item) => view(item).fontSize ?? 60, 0.01)
	);
	const color = $derived(
		span?.color ?? sharedValue(items, (item) => item.color ?? '#ffffff') ?? '#ffffff'
	);
	const italic = $derived((span?.fontStyle ?? primary.fontStyle) === 'italic');
	const underline = $derived(span?.underline ?? primary.underline ?? false);
	const background = $derived(sharedValue(items, (item) => item.backgroundColor ?? null));
	const hasBackground = $derived(sharedValue(items, (item) => Boolean(item.backgroundColor)));

	function effectOf(item: TimelineItem): TextEffectPresetId | 'custom' {
		const shadow = item.textShadow;
		const stroke = (item.strokeWidth ?? 0) > 0;
		if (!shadow && !stroke) return 'none';
		if (shadow && stroke && shadow.offsetX === 0 && shadow.offsetY === 0) return 'glow';
		if (shadow && !stroke) return 'shadow';
		if (stroke && !shadow) return 'outline';
		return 'custom';
	}
	const effect = $derived(sharedValue(items, effectOf));
	const strokeWidth = $derived(sharedNumber(items, (item) => view(item).strokeWidth ?? 0, 0.01));
	const strokeColor = $derived(
		sharedValue(items, (item) => item.strokeColor ?? '#000000') ?? '#000000'
	);
	const shadowX = $derived(
		sharedNumber(items, (item) => view(item).textShadow?.offsetX ?? 0, 0.01)
	);
	const shadowY = $derived(
		sharedNumber(items, (item) => view(item).textShadow?.offsetY ?? 0, 0.01)
	);
	const shadowBlur = $derived(
		sharedNumber(items, (item) => view(item).textShadow?.blur ?? 0, 0.01)
	);
	const shadowColor = $derived(
		sharedValue(items, (item) => item.textShadow?.color ?? '#000000') ?? '#000000'
	);
	const showStroke = $derived(items.some((item) => (item.strokeWidth ?? 0) > 0));
	const showShadow = $derived(items.some((item) => item.textShadow));

	function setEffect(next: TextEffectPresetId): void {
		if (
			applyTextEffectPreset(
				items.map((item) => item.id),
				next
			) > 0
		)
			onedit();
	}

	function setShadowColor(next: string): void {
		if (locked) return;
		execute('UPDATE_TEXT_STYLE', () =>
			timelineStore._updateItems(
				items.map((item) => ({
					id: item.id,
					patch: {
						textShadow: {
							blur: item.textShadow?.blur ?? 0,
							offsetX: item.textShadow?.offsetX ?? 0,
							offsetY: item.textShadow?.offsetY ?? 0,
							color: next
						}
					}
				}))
			)
		);
		onedit();
	}

	function setLayout(next: TextLayoutMode): void {
		if (setTextItemLayout(primary.id, next)) onedit();
	}

	function setTemplateScale(scale: number): void {
		const presetId = primary.textStylePresetId;
		if (!presetId) return;
		const canvas = {
			width: editorSession.project?.metadata.width ?? 1920,
			height: editorSession.project?.metadata.height ?? 1080
		};
		if (
			applyTextStylePreset(
				primary.id,
				presetId,
				canvas,
				scale,
				localizedTextStylePresetCopy(presetId)
			)
		)
			onedit();
	}

	const textAlign = $derived(sharedValue(items, (item) => item.textAlign ?? 'center'));
	const verticalAlign = $derived(sharedValue(items, (item) => item.verticalAlign ?? 'middle'));
</script>

{#snippet alignLeft()}<ProtectedIcon icon="editor-align-left" class="size-3.5" />{/snippet}
{#snippet alignCenter()}
	<ProtectedIcon icon="editor-align-center-horizontal" class="size-3.5" />
{/snippet}
{#snippet alignRight()}<ProtectedIcon icon="editor-align-right" class="size-3.5" />{/snippet}
{#snippet alignTop()}<ProtectedIcon icon="editor-align-top" class="size-3.5" />{/snippet}
{#snippet alignMiddle()}
	<ProtectedIcon icon="editor-align-center-vertical" class="size-3.5" />
{/snippet}
{#snippet alignBottom()}<ProtectedIcon icon="editor-align-bottom" class="size-3.5" />{/snippet}

<Section id="inspector.text" label={m.video_editor_tool_text()} {defaultOpen}>
	{#snippet actions()}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props: menuProps })}
					<button
						{...menuProps}
						type="button"
						class="grid size-[22px] place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
						aria-label={m.video_editor_text_more_actions()}
					>
						<ThemeIcon role="more-horizontal" class="size-3.5" />
					</button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content class="video-editor-theme w-56" align="end">
				{#if onbrowsetextstyles}
					<DropdownMenu.Item onclick={onbrowsetextstyles}>
						{m.video_editor_text_browse_styles()}
					</DropdownMenu.Item>
				{/if}
				{#if oncreatevoice}
					<DropdownMenu.Item
						disabled={!speakable || !single}
						onclick={() => oncreatevoice?.(primary.id, speakable)}
					>
						{m.video_editor_text_create_voice()}
					</DropdownMenu.Item>
				{/if}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	{/snippet}
	<div class="flex flex-col gap-0.5 px-2.5" data-testid="text-section">
		{#if spans.length > 1}
			<SegmentedRow
				label={m.video_editor_text_line()}
				value={String(activeSpan)}
				options={spans.map((_, index) => ({
					value: String(index),
					label: spanLabel(index, spans.length)
				}))}
				onchange={(next) => (spanIndex = Number(next))}
			/>
		{/if}
		{#if single && !primary.timer}
			{#key `${primary.id}:${activeSpan}`}
				<!-- No paint containment: it would clip the focus ring. -->
				<div class="mt-1 mb-1.5 h-20 w-full" style:contain="size layout style">
					<Textarea
						disabled={locked}
						class="h-full w-full resize-none overflow-y-auto text-xs leading-relaxed"
						style="field-sizing:fixed"
						value={span ? span.text : (primary.text ?? '')}
						aria-label={span ? spanLabel(activeSpan, spans.length) : m.video_editor_tool_text()}
						{@attach typing}
						{@attach takeTyping}
					></Textarea>
				</div>
			{/key}
		{/if}
		{#if fieldTarget}
			<SwitchRow
				label={m.video_editor_template_field_menu()}
				tooltip={m.video_editor_template_field_switch_hint()}
				checked={isTemplateField}
				disabled={locked}
				onchange={setTemplateField}
			/>
		{/if}
		<ControlRow label={m.common_font()} disabled={locked} affordances={false}>
			<div class="min-w-0 flex-1">
				<EditorFontPicker
					disabled={locked}
					value={fontFamily}
					onChange={({ family, assetID, weight, style }) =>
						commitStyle({
							fontFamily: family,
							fontAssetId: assetID,
							...(weight === undefined ? {} : { fontWeight: weight }),
							...(style === undefined ? {} : { fontStyle: style })
						})}
				/>
			</div>
		</ControlRow>
		<SelectRow
			label={m.common_weight()}
			value={fontWeight}
			options={WEIGHTS}
			disabled={locked}
			onchange={(next) => commitStyle({ fontWeight: Number(next) })}
		/>
		<NumberControl
			label={m.video_editor_text_size()}
			disabled={locked}
			value={fontSize}
			min={8}
			max={500}
			step={1}
			unit="px"
			slider={false}
			{...span ? spanSizeGesture : sizeGesture}
		/>
		<ControlRow label={m.brand_font_style()} disabled={locked} affordances={false}>
			{#each [{ key: 'italic', on: italic, label: m.common_italic(), toggle: () => commitStyle( { fontStyle: italic ? 'normal' : 'italic' } ) }, { key: 'underline', on: underline, label: m.video_editor_text_underline(), toggle: () => commitStyle( { underline: !underline } ) }] as toggle (toggle.key)}
				<button
					type="button"
					disabled={locked}
					class="h-[var(--editor-22,22px)] min-w-0 flex-1 truncate rounded-[var(--editor-radius,5px)] border border-[var(--video-editor-border)] px-1.5 text-xs text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-45 aria-pressed:bg-[var(--video-editor-selection)] aria-pressed:text-[var(--video-editor-selection-text)] [@media(pointer:coarse)]:h-11"
					class:italic={toggle.key === 'italic'}
					class:underline={toggle.key === 'underline'}
					aria-pressed={toggle.on}
					onclick={toggle.toggle}
				>
					{toggle.label}
				</button>
			{/each}
		</ControlRow>
		<ColorRow
			label={m.video_editor_text_color()}
			value={color}
			disabled={locked}
			oncommit={(next) => commitStyle({ color: next })}
		/>
		{#if !span}
			<SwitchRow
				label={m.common_background()}
				checked={hasBackground}
				disabled={locked}
				onchange={(next) => commitAll({ backgroundColor: next ? '#000000' : undefined })}
			/>
			{#if hasBackground !== false}
				<ColorRow
					label={m.video_editor_text_background_color()}
					value={background ?? '#000000'}
					disabled={locked}
					oncommit={(next) => commitAll({ backgroundColor: next })}
				/>
			{/if}
			<ControlRow label={m.common_alignment()} disabled={locked} affordances={false}>
				<SegmentedControl
					label={m.common_alignment()}
					value={textAlign}
					disabled={locked}
					options={[
						{ value: 'left', label: m.video_editor_align_left(), icon: alignLeft },
						{ value: 'center', label: m.video_editor_align_center(), icon: alignCenter },
						{ value: 'right', label: m.video_editor_align_right(), icon: alignRight }
					]}
					onchange={(next) => commitAll({ textAlign: next })}
				/>
				<SegmentedControl
					label={m.video_editor_text_vertical_alignment()}
					value={verticalAlign}
					disabled={locked}
					options={[
						{ value: 'top', label: m.video_editor_property_top(), icon: alignTop },
						{ value: 'middle', label: m.video_editor_align_center(), icon: alignMiddle },
						{ value: 'bottom', label: m.video_editor_property_bottom(), icon: alignBottom }
					]}
					onchange={(next) => commitAll({ verticalAlign: next })}
				/>
			</ControlRow>
			<ControlRow
				label={m.video_editor_text_effect_style()}
				disabled={locked}
				affordances={false}
				fieldsMinWidth="15rem"
				class="pt-1 pb-0.5"
			>
				<SegmentedControl
					label={m.video_editor_text_effect_style()}
					value={effect === 'custom' ? null : effect}
					disabled={locked}
					options={[
						{ value: 'none', label: m.video_editor_text_effect_none() },
						{ value: 'shadow', label: m.video_editor_text_effect_shadow() },
						{ value: 'outline', label: m.video_editor_gpu_param_outline() },
						{ value: 'glow', label: m.common_glow() }
					]}
					onchange={setEffect}
				/>
			</ControlRow>
			{#if showStroke}
				<NumberControl
					label={m.common_stroke()}
					disabled={locked}
					value={strokeWidth}
					defaultValue={0}
					min={0}
					max={30}
					step={0.5}
					unit="px"
					{...strokeGesture}
				/>
				<ColorRow
					label={m.video_editor_text_stroke_color()}
					value={strokeColor}
					disabled={locked}
					oncommit={(next) => commitAll({ strokeColor: next })}
				/>
			{/if}
			{#if showShadow}
				<NumberControl
					label={m.video_editor_text_shadow_x()}
					disabled={locked}
					value={shadowX}
					defaultValue={0}
					min={-100}
					max={100}
					step={1}
					unit="px"
					{...shadowGestures.x}
				/>
				<NumberControl
					label={m.video_editor_text_shadow_y()}
					disabled={locked}
					value={shadowY}
					defaultValue={0}
					min={-100}
					max={100}
					step={1}
					unit="px"
					{...shadowGestures.y}
				/>
				<NumberControl
					label={m.common_shadow_blur()}
					disabled={locked}
					value={shadowBlur}
					defaultValue={0}
					min={0}
					max={160}
					step={1}
					unit="px"
					{...shadowGestures.blur}
				/>
				<ColorRow
					label={m.common_shadow_color()}
					value={shadowColor}
					disabled={locked}
					oncommit={setShadowColor}
				/>
			{/if}
		{/if}
		{#if single && layout && !primary.timer}
			<SegmentedRow
				label={m.video_editor_text_lines()}
				value={layout}
				disabled={locked}
				options={[
					{ value: 'single', label: '1' },
					{ value: 'two', label: '2' },
					{ value: 'three', label: '3' }
				]}
				onchange={setLayout}
			/>
		{/if}
		{#if single && primary.textStylePresetId}
			<NumberControl
				label={m.video_editor_text_template_scale()}
				disabled={locked}
				value={primary.textStyleScale ?? 1}
				defaultValue={1}
				min={0.5}
				max={6}
				step={0.05}
				displayScale={100}
				unit="%"
				onbegin={() => {}}
				oncommit={setTemplateScale}
			/>
		{/if}
	</div>
</Section>
