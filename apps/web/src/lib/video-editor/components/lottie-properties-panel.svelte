<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import {
		ColorRow,
		ControlRow,
		HintButton,
		NumberControl,
		ScrubField,
		Section,
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { updateItemProperties } from '#lib/video-editor/timeline/actions/items.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { resolveMediaBlob } from '#lib/video-editor/media/import.svelte.ts';
	import {
		extractLottieAnimation,
		extractLottieManifest,
		parseLottieMetadata,
		type LottieAnimationEntry
	} from '#lib/video-editor/lottie/metadata.ts';
	import { extractLottieTextLayers, type LottieTextLayer } from '#lib/video-editor/lottie/text.ts';
	import {
		extractLottieColorLayers,
		type LottieColorLayer
	} from '#lib/video-editor/lottie/color.ts';
	import {
		extractLottieValueSlots,
		type LottieValueSlot,
		type LottieSlotValue
	} from '#lib/video-editor/lottie/slots.ts';

	let {
		item,
		defaultOpen = true,
		onedit
	}: { item: TimelineItem; defaultOpen?: boolean; onedit: () => void } = $props();
	const maxFrame = $derived(Math.max(0, (item.lottieTotalFrames ?? 1) - 1));
	let textLayers = $state<LottieTextLayer[]>([]);
	let colorLayers = $state<LottieColorLayer[]>([]);
	let valueSlots = $state<LottieValueSlot[]>([]);
	let animations = $state<LottieAnimationEntry[]>([]);
	let themes = $state<string[]>([]);
	let inspectorLoading = $state(false);
	let inspectorError = $state(false);
	let showOtherColors = $state(false);
	const colorGroups = $derived.by(() => {
		const groups = new Map<
			string,
			{ original: string; keys: string[]; label: string; named: boolean }
		>();
		for (const layer of colorLayers) {
			const group = groups.get(layer.color);
			if (group) {
				group.keys.push(layer.key);
				if (layer.named) {
					group.named = true;
					group.label = layer.label;
				}
			} else {
				groups.set(layer.color, {
					original: layer.color,
					keys: [layer.key],
					label: layer.label,
					named: layer.named
				});
			}
		}
		return [...groups.values()];
	});
	const namedColors = $derived(colorGroups.filter((group) => group.named));
	const otherColors = $derived(colorGroups.filter((group) => !group.named));

	$effect(() => {
		const mediaId = item.mediaId;
		const animationId = item.lottieAnimationId;
		textLayers = [];
		colorLayers = [];
		valueSlots = [];
		animations = [];
		themes = [];
		inspectorError = false;
		if (!mediaId) return;
		const media = mediaPool.get(mediaId);
		if (!media) return;
		let disposed = false;
		inspectorLoading = true;
		void resolveMediaBlob(media)
			.then((blob) => blob.arrayBuffer())
			.then((buffer) => {
				const bytes = new Uint8Array(buffer);
				const animation = extractLottieAnimation(bytes, { animationId });
				const manifest = extractLottieManifest(bytes);
				if (disposed) return;
				textLayers = animation ? extractLottieTextLayers(animation) : [];
				colorLayers = animation ? extractLottieColorLayers(animation) : [];
				valueSlots = animation ? extractLottieValueSlots(animation) : [];
				animations = manifest?.animations ?? [];
				themes = manifest?.themes ?? [];
			})
			.catch(() => {
				if (!disposed) inspectorError = true;
			})
			.finally(() => {
				if (!disposed) inspectorLoading = false;
			});
		return () => {
			disposed = true;
		};
	});

	function commit(patch: Partial<TimelineItem>): void {
		if (updateItemProperties(item.id, patch, 'UPDATE_LOTTIE_PROPERTIES')) onedit();
	}

	function setNumber(
		property: 'speed' | 'lottieSegmentStart' | 'lottieSegmentEnd',
		value: number
	): void {
		if (!Number.isFinite(value)) return;
		if (property === 'speed') {
			commit({ speed: Math.max(0.05, Math.min(16, value)) });
			return;
		}
		const next = Math.max(0, Math.min(maxFrame, Math.round(value)));
		if (property === 'lottieSegmentStart') {
			commit({
				lottieSegmentStart: next,
				lottieSegmentEnd: Math.max(next, item.lottieSegmentEnd ?? maxFrame)
			});
		} else {
			commit({
				lottieSegmentStart: Math.min(item.lottieSegmentStart ?? 0, next),
				lottieSegmentEnd: next
			});
		}
	}

	function useMarker(name: string): void {
		const marker = item.lottieMarkers?.find((candidate) => candidate.name === name);
		if (!marker) return;
		const start = Math.max(0, Math.min(Math.round(marker.start), maxFrame));
		const end =
			marker.duration > 0
				? Math.max(start, Math.min(Math.round(marker.start + marker.duration), maxFrame))
				: maxFrame;
		commit({ lottieSegmentStart: start, lottieSegmentEnd: end });
	}

	function setAnimation(animationId: string): void {
		if (!item.mediaId || animationId === item.lottieAnimationId) return;
		const media = mediaPool.get(item.mediaId);
		if (!media) return;
		void resolveMediaBlob(media)
			.then((blob) => blob.arrayBuffer())
			.then((buffer) => {
				const animation = extractLottieAnimation(new Uint8Array(buffer), { animationId });
				const metadata = parseLottieMetadata(animation);
				const patch: Partial<TimelineItem> = {
					lottieAnimationId: animationId,
					lottieSegmentStart: undefined,
					lottieSegmentEnd: undefined,
					lottieTextOverrides: undefined,
					lottieColorOverrides: undefined,
					lottieSlotOverrides: undefined
				};
				if (metadata) {
					patch.lottieTotalFrames = metadata.totalFrames;
					patch.lottieFrameRate = metadata.frameRate;
					patch.sourceFps = metadata.frameRate;
					patch.sourceWidth = metadata.width;
					patch.sourceHeight = metadata.height;
					patch.lottieMarkers = metadata.markers;
				}
				commit(patch);
			})
			.catch(() => undefined);
	}

	function setText(layer: LottieTextLayer, value: string): void {
		const next = { ...(item.lottieTextOverrides ?? {}) };
		if (value === layer.text) delete next[layer.key];
		else next[layer.key] = value;
		commit({ lottieTextOverrides: Object.keys(next).length ? next : undefined });
	}

	function setColor(keys: string[], original: string, value: string): void {
		const next = { ...(item.lottieColorOverrides ?? {}) };
		for (const key of keys) {
			if (value.toLowerCase() === original.toLowerCase()) delete next[key];
			else next[key] = value;
		}
		commit({ lottieColorOverrides: Object.keys(next).length ? next : undefined });
	}

	function setSlot(slot: LottieValueSlot, value: LottieSlotValue): void {
		const next = { ...(item.lottieSlotOverrides ?? {}) };
		const same =
			Array.isArray(value) && Array.isArray(slot.value)
				? value[0] === slot.value[0] && value[1] === slot.value[1]
				: value === slot.value;
		if (same) delete next[slot.id];
		else next[slot.id] = value;
		commit({ lottieSlotOverrides: Object.keys(next).length ? next : undefined });
	}
</script>

{#snippet subheading(label: string, resettable: boolean, reset: () => void)}
	<div class="flex min-h-7 items-center justify-between gap-2 pt-1">
		<h4 class="text-xs font-medium text-[var(--video-editor-muted)]">{label}</h4>
		{#if resettable}
			<button
				type="button"
				class="rounded px-1.5 py-0.5 text-xs text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
				onclick={reset}>{m.video_editor_lottie_reset()}</button
			>
		{/if}
	</div>
{/snippet}

{#snippet colorRows(groups: typeof colorGroups)}
	{#each groups as group (group.original)}
		<ColorRow
			label={group.label}
			value={item.lottieColorOverrides?.[group.keys[0]!] ?? group.original}
			defaultValue={group.original}
			oncommit={(value) => setColor(group.keys, group.original, value)}
		/>
	{/each}
{/snippet}

<Section
	id="inspector.lottie"
	label={m.video_editor_lottie()}
	summary={`${item.lottieTotalFrames ?? 1}f · ${(item.lottieFrameRate ?? 30).toFixed(0)} fps`}
	{defaultOpen}
>
	{#snippet actions()}
		<HintButton label={m.video_editor_lottie_hint()} hint={m.video_editor_lottie_hint()} />
	{/snippet}
	<div class="flex flex-col px-2.5" aria-label={m.video_editor_lottie()} role="group">
		{#if animations.length > 1}
			<SelectRow
				label={m.video_editor_lottie_animation()}
				value={item.lottieAnimationId ?? animations[0]?.id ?? ''}
				options={animations.map((animation) => ({ value: animation.id, label: animation.id }))}
				onchange={setAnimation}
			/>
		{/if}
		{#if themes.length > 0}
			<SelectRow
				label={m.video_editor_lottie_theme()}
				value={item.lottieThemeId ?? ''}
				options={[
					{ value: '', label: m.video_editor_lottie_theme_none() },
					...themes.map((theme) => ({ value: theme, label: theme }))
				]}
				onchange={(value) => commit({ lottieThemeId: value || undefined })}
			/>
		{/if}
		<NumberControl
			label={m.video_editor_lottie_speed()}
			value={item.speed ?? 1}
			defaultValue={1}
			min={0.05}
			max={4}
			step={0.05}
			unit="×"
			oncommit={(value) => setNumber('speed', value)}
		/>
		<SwitchRow
			label={m.video_editor_lottie_repeat()}
			checked={item.lottieLoop ?? true}
			onchange={(checked) => commit({ lottieLoop: checked })}
		/>
		{#if item.lottieLoop ?? true}
			<SegmentedRow
				label={m.video_editor_lottie_repeat_mode()}
				value={item.lottieLoopMode ?? 'loop'}
				options={[
					{ value: 'loop', label: m.video_editor_lottie_loop() },
					{ value: 'pingpong', label: m.video_editor_lottie_ping_pong() }
				]}
				onchange={(value) => commit({ lottieLoopMode: value })}
			/>
		{/if}
		<SwitchRow
			label={m.video_editor_lottie_reverse()}
			checked={item.lottieReversed ?? false}
			onchange={(checked) => commit({ lottieReversed: checked })}
		/>
		{#if item.lottieMarkers && item.lottieMarkers.length > 0}
			<SelectRow
				label={m.video_editor_lottie_marker()}
				value={null}
				options={(item.lottieMarkers ?? []).map((marker) => ({
					value: marker.name,
					label: marker.name
				}))}
				onchange={useMarker}
			/>
		{/if}
		<NumberControl
			label={m.video_editor_property_start()}
			value={item.lottieSegmentStart ?? 0}
			defaultValue={0}
			min={0}
			max={maxFrame}
			step={1}
			unit="f"
			oncommit={(value) => setNumber('lottieSegmentStart', value)}
		/>
		<NumberControl
			label={m.video_editor_property_end()}
			value={item.lottieSegmentEnd ?? maxFrame}
			defaultValue={maxFrame}
			min={0}
			max={maxFrame}
			step={1}
			unit="f"
			oncommit={(value) => setNumber('lottieSegmentEnd', value)}
		/>
		{#if inspectorLoading}
			<p class="py-1 text-xs text-[var(--video-editor-muted)]" role="status">
				{m.video_editor_lottie_inspecting()}
			</p>
		{:else if inspectorError}
			<p class="py-1 text-xs text-[var(--video-editor-danger-text)]" role="alert">
				{m.video_editor_lottie_inspector_error()}
			</p>
		{/if}

		{#if textLayers.length > 0}
			{@render subheading(
				m.video_editor_lottie_text_layers(),
				Boolean(item.lottieTextOverrides),
				() => commit({ lottieTextOverrides: undefined })
			)}
			{#each textLayers as layer (layer.key)}
				<ControlRow label={layer.label} affordances={false}>
					<Input
						class="h-[var(--editor-22,22px)] w-full min-w-0 rounded bg-[var(--video-editor-field)] px-1.5 text-xs text-[var(--video-editor-field-text)]"
						aria-label={layer.label}
						value={item.lottieTextOverrides?.[layer.key] ?? layer.text}
						onchange={(event) => setText(layer, event.currentTarget.value)}
					/>
				</ControlRow>
			{/each}
		{/if}

		{#if colorGroups.length > 0}
			{@render subheading(m.video_editor_lottie_colors(), Boolean(item.lottieColorOverrides), () =>
				commit({ lottieColorOverrides: undefined })
			)}
			{@render colorRows(namedColors.length > 0 ? namedColors : otherColors)}
			{#if namedColors.length > 0 && otherColors.length > 0}
				<button
					type="button"
					class="min-h-7 rounded px-1 text-start text-xs text-[var(--video-editor-muted)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
					onclick={() => (showOtherColors = !showOtherColors)}
				>
					{showOtherColors
						? m.video_editor_lottie_hide_other_colors()
						: m.video_editor_lottie_show_other_colors({ count: otherColors.length })}
				</button>
				{#if showOtherColors}{@render colorRows(otherColors)}{/if}
			{/if}
		{/if}

		{#if valueSlots.length > 0}
			{@render subheading(
				m.video_editor_lottie_properties(),
				Boolean(item.lottieSlotOverrides),
				() => commit({ lottieSlotOverrides: undefined })
			)}
			{#each valueSlots as slot (slot.id)}
				{@const current = item.lottieSlotOverrides?.[slot.id] ?? slot.value}
				{#if slot.type === 'scalar'}
					<NumberControl
						label={slot.label}
						value={typeof current === 'number' ? current : Number(slot.value)}
						defaultValue={typeof slot.value === 'number' ? slot.value : undefined}
						step={0.1}
						oncommit={(value) => setSlot(slot, value)}
					/>
				{:else}
					{@const vector = Array.isArray(current) ? current : (slot.value as [number, number])}
					<ControlRow label={slot.label} fieldsMinWidth="8.5rem" affordances={false}>
						{#each [0, 1] as axis (axis)}
							<ScrubField
								boxed
								prefix={axis === 0 ? 'X' : 'Y'}
								ariaLabel={`${slot.label} ${axis === 0 ? 'X' : 'Y'}`}
								value={vector[axis] ?? 0}
								step={0.1}
								precision={1}
								onValueCommit={(value) =>
									setSlot(slot, axis === 0 ? [value, vector[1]] : [vector[0], value])}
							/>
						{/each}
					</ControlRow>
				{/if}
			{/each}
		{/if}
	</div>
</Section>
