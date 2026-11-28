<script lang="ts">
	import { tick } from 'svelte';
	import ReorderList from '$lib/components/reorder-list.svelte';
	import {
		Disclosure as EditorDisclosure,
		EditorSwitch,
		NumberControl,
		Section,
		type ControlGestureCallbacks
	} from '$lib/components/editor-density';
	import { Button } from '$lib/components/ui/button';
	import AppSelect, { type AppSelectOption } from '$lib/components/app-select.svelte';
	import { ThemeIcon } from '$lib/themes/icons';
	import { m } from '$lib/paraglide/messages';
	import type { TimelineItem } from '$lib/video-editor/project/types';
	import { updateItemProperties } from '$lib/video-editor/timeline/actions/items';
	import { createPropertyGesture } from '$lib/video-editor/timeline/actions/property-gesture';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import {
		createDefaultAudioEffect,
		isAudioEffectType,
		normalizeAudioEffects,
		reorderAudioEffects,
		type AudioEffect,
		type AudioEffectType
	} from '$lib/video-editor/audio/audio-effects';

	let {
		item,
		defaultOpen = false,
		onedit
	}: {
		item: TimelineItem;
		defaultOpen?: boolean;
		/** Schedules autosave after every committed rack edit. */
		onedit: () => void;
	} = $props();

	interface ParamSpec {
		key: string;
		label: () => string;
		min: number;
		max: number;
		step: number;
		unit?: string;
		displayScale?: number;
		precision?: number;
	}

	const percent = { unit: '%', displayScale: 100 };
	const PARAMS = {
		compressor: [
			{
				key: 'thresholdDb',
				label: m.video_editor_audio_effects_threshold,
				min: -60,
				max: 0,
				step: 1,
				unit: 'dB'
			},
			{
				key: 'ratio',
				label: m.video_editor_audio_effects_ratio,
				min: 1,
				max: 20,
				step: 0.5,
				unit: ':1'
			},
			{
				key: 'attackMs',
				label: m.video_editor_audio_effects_attack,
				min: 0.1,
				max: 100,
				step: 1,
				unit: 'ms',
				precision: 1
			},
			{
				key: 'makeupGainDb',
				label: m.video_editor_audio_effects_makeup,
				min: -12,
				max: 12,
				step: 0.5,
				unit: 'dB'
			}
		],
		pan: [
			{ key: 'pan', label: m.video_editor_audio_effects_pan_label, min: -1, max: 1, step: 0.05 }
		],
		reverb: [
			{
				key: 'decaySeconds',
				label: m.video_editor_audio_effects_decay,
				min: 0.1,
				max: 6,
				step: 0.1,
				unit: 's'
			},
			{
				key: 'wet',
				label: m.video_editor_audio_effects_wet,
				min: 0,
				max: 1,
				step: 0.05,
				...percent
			}
		],
		delay: [
			{
				key: 'timeMs',
				label: m.video_editor_audio_effects_time,
				min: 1,
				max: 2000,
				step: 10,
				unit: 'ms'
			},
			{
				key: 'mix',
				label: m.video_editor_audio_effects_mix,
				min: 0,
				max: 1,
				step: 0.05,
				...percent
			},
			{
				key: 'feedback',
				label: m.video_editor_audio_effects_feedback,
				min: 0,
				max: 0.92,
				step: 0.05,
				...percent
			}
		],
		chorus: [
			{
				key: 'rateHz',
				label: m.video_editor_audio_effects_rate,
				min: 0.05,
				max: 8,
				step: 0.1,
				unit: 'Hz',
				precision: 2
			},
			{
				key: 'depthMs',
				label: m.video_editor_audio_effects_depth,
				min: 0.2,
				max: 12,
				step: 0.5,
				unit: 'ms',
				precision: 1
			}
		],
		flanger: [
			{
				key: 'rateHz',
				label: m.video_editor_audio_effects_rate,
				min: 0.05,
				max: 5,
				step: 0.1,
				unit: 'Hz',
				precision: 2
			},
			{
				key: 'depthMs',
				label: m.video_editor_audio_effects_depth,
				min: 0.2,
				max: 8,
				step: 0.2,
				unit: 'ms'
			}
		],
		distortion: [
			{
				key: 'amount',
				label: m.video_editor_audio_effects_amount,
				min: 0,
				max: 1,
				step: 0.05,
				...percent
			},
			{
				key: 'mix',
				label: m.video_editor_audio_effects_mix,
				min: 0,
				max: 1,
				step: 0.05,
				...percent
			}
		]
	} satisfies Record<AudioEffectType, readonly ParamSpec[]>;

	let rackElement = $state<HTMLElement>();
	let addType = $state('');
	const effects = $derived(normalizeAudioEffects(item.audioEffects));
	const rackScope = $derived(item.id);
	const rackEntries = $derived(effects.map((effect) => ({ key: effect.id, effect })));

	/** Discrete rack edits (add, toggle, remove, reset, reorder): one entry and one autosave each. */
	function commit(next: AudioEffect[]): boolean {
		const changed = updateItemProperties(
			item.id,
			next.length > 0 ? { audioEffects: next } : { audioEffects: undefined },
			'UPDATE_CLIP_AUDIO_EFFECTS'
		);
		if (changed) onedit();
		return changed;
	}

	function addEffect(type: string): void {
		addType = '';
		if (!isAudioEffectType(type)) return;
		commit([...effects, createDefaultAudioEffect(type)]);
	}

	function toggleEnabled(id: string): void {
		commit(
			effects.map((effect) => (effect.id === id ? { ...effect, enabled: !effect.enabled } : effect))
		);
	}

	function removeEffect(id: string): void {
		commit(effects.filter((effect) => effect.id !== id));
	}

	function resetEffect(id: string): void {
		commit(
			effects.map((effect) => {
				if (effect.id !== id) return effect;
				const def = createDefaultAudioEffect(effect.type, effect.id);
				return { ...def, id: effect.id, enabled: effect.enabled };
			})
		);
	}

	function clearAll(): void {
		commit([]);
	}

	async function move(event: MouseEvent, from: number, to: number): Promise<void> {
		const action = event.currentTarget;
		const ownedFocus = document.activeElement === action;
		const itemId = item.id;
		const effectId = effects[from]?.id;
		if (!effectId || !commit(reorderAudioEffects(effects, from, to))) return;
		await tick();
		if (!ownedFocus || !(action instanceof HTMLElement) || item.id !== itemId) return;
		if (document.activeElement !== action && document.activeElement !== document.body) return;
		if (action.isConnected && !action.matches(':disabled')) {
			action.focus();
			return;
		}
		rackElement
			?.querySelector<HTMLButtonElement>(
				`[data-effect-id="${CSS.escape(effectId)}"] [data-reorder-direction]:not(:disabled)`
			)
			?.focus();
	}

	/** Writes one parameter without history; the gesture records one entry on commit. */
	function writeParam(itemId: string, effectId: string, key: string, value: number): void {
		const current = timelineStore.itemById.get(itemId);
		if (!current) return;
		const next = normalizeAudioEffects(current.audioEffects).map((effect) =>
			effect.id === effectId
				? (normalizeAudioEffects([{ ...effect, [key]: value }])[0] ?? effect)
				: effect
		);
		timelineStore._updateItems([{ id: itemId, patch: { audioEffects: next } }]);
	}

	// Gestures keep their pre-drag snapshot across re-renders, so cache them per parameter.
	const gestures = new Map<string, ControlGestureCallbacks>();
	function paramGesture(effectId: string, key: string): ControlGestureCallbacks {
		const itemId = item.id;
		const cacheKey = `${itemId}:${effectId}:${key}`;
		let gesture = gestures.get(cacheKey);
		if (!gesture) {
			gesture = createPropertyGesture({
				enabled: () => timelineStore.itemById.has(itemId),
				command: () => ({
					type: 'UPDATE_CLIP_AUDIO_EFFECTS',
					payload: { ids: [itemId], property: key }
				}),
				write: (value) => writeParam(itemId, effectId, key, value),
				onedit: () => onedit()
			});
			gestures.set(cacheKey, gesture);
		}
		return gesture;
	}

	function paramsFor(type: AudioEffectType): readonly ParamSpec[] {
		return PARAMS[type];
	}

	/** The effect's numeric parameters by field name (the rack edits only numbers). */
	function numericParams(effect: AudioEffect): Map<string, number> {
		return new Map(
			Object.entries(effect).filter((entry): entry is [string, number] => Number.isFinite(entry[1]))
		);
	}

	function defaultParams(type: AudioEffectType): Map<string, number> {
		return numericParams(createDefaultAudioEffect(type, 'default'));
	}

	const addOptions: AppSelectOption[] = [
		{ value: 'compressor', label: m.video_editor_audio_effects_compressor() },
		{ value: 'pan', label: m.video_editor_audio_effects_pan() },
		{ value: 'reverb', label: m.video_editor_audio_effects_reverb() },
		{ value: 'delay', label: m.video_editor_audio_effects_delay() },
		{ value: 'chorus', label: m.video_editor_audio_effects_chorus() },
		{ value: 'flanger', label: m.video_editor_audio_effects_flanger() },
		{ value: 'distortion', label: m.video_editor_audio_effects_distortion() }
	];

	function labelFor(type: AudioEffectType): string {
		return addOptions.find((option) => option.value === type)?.label ?? type;
	}
</script>

<Section
	id="inspector.audio.effects"
	label={m.video_editor_audio_effects_title()}
	{defaultOpen}
	summary={effects.length === 0
		? m.common_none()
		: m.video_editor_audio_effects_count({
				count: effects.length,
				enabled: effects.filter((effect) => effect.enabled).length
			})}
>
	<div class="space-y-2 px-2.5">
		<div class="flex items-center gap-1">
			<AppSelect
				bind:value={addType}
				options={[
					{ value: '', label: m.video_editor_audio_effects_add_placeholder() },
					...addOptions
				]}
				ariaLabel={m.video_editor_audio_effects_add_aria()}
				class="h-[25px] flex-1 text-xs"
				onValueChange={addEffect}
			/>
			{#if effects.length > 0}
				<Button
					type="button"
					size="sm"
					variant="ghost"
					class="h-[25px] px-2 text-xs"
					onclick={clearAll}>{m.video_editor_audio_effects_clear()}</Button
				>
			{/if}
		</div>

		{#if effects.length === 0}
			<p
				class="truncate rounded bg-[var(--video-editor-control)] px-2 py-1 text-[11px] text-[var(--video-editor-muted)]"
				title={m.video_editor_audio_effects_empty()}
			>
				{m.video_editor_audio_effects_empty()}
			</p>
		{:else}
			<div bind:this={rackElement}>
				<ReorderList
					items={rackEntries}
					scope={rackScope}
					label={m.video_editor_audio_effects_rack_aria()}
					onReorder={(entries) => commit(entries.map((entry) => entry.effect))}
				>
					{#snippet item(entry, index, handle)}
						{@const effect = entry.effect}
						{@const name = labelFor(effect.type)}
						{@const values = numericParams(effect)}
						{@const defaults = defaultParams(effect.type)}
						<div
							data-effect-id={effect.id}
							class="mt-1 rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-canvas)]"
						>
							<EditorDisclosure label={name}>
								{#snippet actions()}
									<button
										{...handle}
										type="button"
										aria-label={m.video_editor_audio_effects_reorder({ name })}
										class="grid size-[22px] shrink-0 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
										><ThemeIcon role="drag" class="size-3.5" /></button
									>
									<EditorSwitch
										class="mx-1"
										label={effect.enabled
											? m.video_editor_audio_effects_bypass({ name })
											: m.video_editor_audio_effects_enable({ name })}
										checked={effect.enabled}
										onchange={() => toggleEnabled(effect.id)}
									/>
									<button
										type="button"
										class="rounded bg-[var(--video-editor-control)] px-1.5 py-0.5 text-xs text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
										aria-label={m.video_editor_audio_effects_reset_effect({ name })}
										onclick={() => resetEffect(effect.id)}
										>{m.video_editor_audio_effects_reset()}</button
									>
									<button
										type="button"
										class="grid size-[22px] place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
										aria-label={m.video_editor_audio_effects_remove_effect({ name })}
										onclick={() => removeEffect(effect.id)}
										><ThemeIcon role="delete" class="size-3.5" /></button
									>
								{/snippet}
								<div class="border-t border-[var(--video-editor-border)] px-2 py-1.5">
									<div class="mb-1 flex gap-1">
										<Button
											type="button"
											size="sm"
											variant="ghost"
											class="h-[var(--editor-22,22px)] px-1.5 text-xs"
											disabled={index === 0}
											aria-label={m.video_editor_audio_effects_move_up({ name })}
											data-reorder-direction="up"
											onclick={(event) => move(event, index, index - 1)}>↑</Button
										>
										<Button
											type="button"
											size="sm"
											variant="ghost"
											class="h-[var(--editor-22,22px)] px-1.5 text-xs"
											disabled={index === effects.length - 1}
											aria-label={m.video_editor_audio_effects_move_down({ name })}
											data-reorder-direction="down"
											onclick={(event) => move(event, index, index + 1)}>↓</Button
										>
										<span class="ms-1 self-center text-xs text-[var(--video-editor-muted)]"
											>{m.video_editor_audio_effects_order({
												position: index + 1,
												total: effects.length
											})}</span
										>
									</div>
									{#each paramsFor(effect.type) as spec (spec.key)}
										{@const label = spec.label()}
										<NumberControl
											{label}
											value={values.get(spec.key) ?? 0}
											defaultValue={defaults.get(spec.key)}
											min={spec.min}
											max={spec.max}
											step={spec.step}
											unit={spec.unit}
											displayScale={spec.displayScale}
											precision={spec.precision}
											resetLabel={m.editor_control_reset({ name: `${name}: ${label}` })}
											{...paramGesture(effect.id, spec.key)}
										/>
									{/each}
								</div>
							</EditorDisclosure>
						</div>
					{/snippet}
				</ReorderList>
			</div>
		{/if}
	</div>
</Section>
