<!--
	Full parametric EQ for a clip, track or master: preset, bypass and output
	in the header, the response curve, then one card per band in a row.
	Layout follows FreeCut's EQ pop-out (MIT) band cards.
-->
<script lang="ts">
	/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion -- band descriptors map typed resolved EQ keys to narrow patches. */
	import AppSelect from '#lib/components/app-select.svelte';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import {
		EditorSwitch,
		NumberControl,
		ScrubField,
		SelectRow
	} from '#lib/components/editor-density/index.ts';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import {
		AUDIO_EQ_GAIN_DB_MAX,
		AUDIO_EQ_GAIN_DB_MIN,
		AUDIO_EQ_PRESETS,
		AUDIO_EQ_Q_MAX,
		AUDIO_EQ_Q_MIN,
		DEFAULT_AUDIO_EQ_SETTINGS,
		findAudioEqPresetId,
		getAudioEqPresetById,
		type AudioEqPresetId
	} from '#lib/video-editor/audio/audio-eq.ts';
	import {
		AUDIO_EQ_BAND1_FILTER_OPTIONS,
		AUDIO_EQ_BAND6_FILTER_OPTIONS,
		AUDIO_EQ_INNER_FILTER_OPTIONS,
		AUDIO_EQ_SLOPE_OPTIONS
	} from '#lib/video-editor/audio/audio-eq-ui.ts';
	import {
		createEqTargetGesture,
		readEqTarget,
		type EqTarget
	} from '#lib/video-editor/audio/eq-target.ts';
	import type { AudioEqSettings, ResolvedAudioEqSettings } from '#lib/video-editor/audio/types.ts';
	import AudioEqCurveEditor from '../audio-eq-curve-editor.svelte';
	import { eqPresetLabel, eqFilterLabel } from './eq-labels';

	let {
		target,
		onedit,
		curveClass = 'h-56'
	}: { target: EqTarget; onedit: () => void; curveClass?: string } = $props();

	type BandKey = 'band1' | 'low' | 'lowMid' | 'highMid' | 'high' | 'band6';
	interface Band {
		key: BandKey;
		label: () => string;
		types: readonly string[];
		slope: boolean;
	}

	const BANDS: readonly Band[] = [
		{
			key: 'band1',
			label: m.video_editor_audio_eq_band_1,
			types: AUDIO_EQ_BAND1_FILTER_OPTIONS,
			slope: true
		},
		{
			key: 'low',
			label: m.video_editor_audio_eq_low,
			types: AUDIO_EQ_INNER_FILTER_OPTIONS,
			slope: false
		},
		{
			key: 'lowMid',
			label: m.video_editor_audio_eq_low_mid,
			types: AUDIO_EQ_INNER_FILTER_OPTIONS,
			slope: false
		},
		{
			key: 'highMid',
			label: m.video_editor_audio_eq_high_mid,
			types: AUDIO_EQ_INNER_FILTER_OPTIONS,
			slope: false
		},
		{
			key: 'high',
			label: m.video_editor_audio_eq_high,
			types: AUDIO_EQ_INNER_FILTER_OPTIONS,
			slope: false
		},
		{
			key: 'band6',
			label: m.video_editor_audio_eq_band_6,
			types: AUDIO_EQ_BAND6_FILTER_OPTIONS,
			slope: true
		}
	];

	const eq = $derived(readEqTarget(target));
	const settings = $derived(eq.settings);
	const disabled = $derived(eq.locked || eq.mixed || eq.enabled === false);
	const preset = $derived(eq.mixed ? null : (findAudioEqPresetId(settings) ?? 'custom'));
	const presetOptions = $derived([
		...(preset === 'custom' ? [{ value: 'custom', label: m.video_editor_audio_eq_custom() }] : []),
		...AUDIO_EQ_PRESETS.map((entry) => ({ value: entry.id, label: eqPresetLabel(entry.id) }))
	]);

	const gesture = createEqTargetGesture(
		() => target,
		() => onedit()
	);

	function commit(patch: Partial<AudioEqSettings>): void {
		gesture.begin();
		gesture.commit(patch);
	}

	function field(
		band: BandKey,
		name: 'Enabled' | 'Type' | 'FrequencyHz' | 'GainDb' | 'Q' | 'SlopeDbPerOct'
	) {
		return `${band}${name}` as keyof ResolvedAudioEqSettings & keyof AudioEqSettings;
	}

	function read(band: BandKey, name: Parameters<typeof field>[1]) {
		return settings[field(band, name)];
	}

	function isPass(type: unknown): boolean {
		return type === 'high-pass' || type === 'low-pass';
	}

	/** One numeric band field as a gesture (drag, type, step), committed once. */
	const bandGestures = new Map<string, ReturnType<typeof numberGesture>>();
	function numberGesture(key: keyof AudioEqSettings) {
		return {
			onbegin: () => gesture.begin(),
			oninput: (value: number) => gesture.live({ [key]: value } as Partial<AudioEqSettings>),
			oncommit: (value: number) => gesture.commit({ [key]: value } as Partial<AudioEqSettings>),
			oncancel: () => gesture.cancel()
		};
	}
	function bandGesture(band: BandKey, name: 'FrequencyHz' | 'GainDb' | 'Q') {
		const key = field(band, name);
		let cached = bandGestures.get(key);
		if (!cached) {
			cached = numberGesture(key);
			bandGestures.set(key, cached);
		}
		return cached;
	}
	const outputGesture = numberGesture('outputGainDb');

	function resetBand(band: BandKey): void {
		const patch: Partial<AudioEqSettings> = {};
		for (const name of [
			'Enabled',
			'Type',
			'FrequencyHz',
			'GainDb',
			'Q',
			'SlopeDbPerOct'
		] as const) {
			const key = field(band, name);
			if (key in DEFAULT_AUDIO_EQ_SETTINGS)
				Object.assign(patch, { [key]: DEFAULT_AUDIO_EQ_SETTINGS[key] });
		}
		commit(patch);
	}

	function bandModified(band: BandKey): boolean {
		return (['Enabled', 'Type', 'FrequencyHz', 'GainDb', 'Q', 'SlopeDbPerOct'] as const).some(
			(name) => {
				const key = field(band, name);
				return key in DEFAULT_AUDIO_EQ_SETTINGS && settings[key] !== DEFAULT_AUDIO_EQ_SETTINGS[key];
			}
		);
	}
</script>

{#snippet cell(
	band: Band,
	name: 'FrequencyHz' | 'GainDb' | 'Q',
	label: string,
	spec: { min: number; max: number; step: number; precision: number; unit: string; off?: boolean }
)}
	{@const gestureFor = bandGesture(band.key, name)}
	{@const on = Boolean(read(band.key, 'Enabled'))}
	<span class="pt-1 text-xs text-[var(--video-editor-muted)]">{label}</span>
	<div class="flex">
		<ScrubField
			boxed
			ariaLabel={`${band.label()}: ${label}`}
			value={eq.mixed ? null : Number(read(band.key, name))}
			placeholder={m.video_editor_property_mixed()}
			min={spec.min}
			max={spec.max}
			step={spec.step}
			precision={spec.precision}
			suffix={spec.unit}
			disabled={disabled || !on || spec.off}
			onbegin={gestureFor.onbegin}
			onValueChange={gestureFor.oninput}
			onValueCommit={gestureFor.oncommit}
			onValueCancel={gestureFor.oncancel}
		/>
	</div>
{/snippet}

<div class="flex min-h-0 flex-col gap-2" data-audio-eq-editor>
	<div class="flex flex-wrap items-center gap-x-4 gap-y-1">
		<div class="min-w-56 flex-1">
			<SelectRow
				label={m.video_editor_audio_eq_preset()}
				value={preset}
				options={presetOptions}
				defaultValue="flat"
				disabled={eq.locked || eq.enabled === false}
				onchange={(id) => {
					const next = getAudioEqPresetById(id as AudioEqPresetId);
					if (next) commit({ enabled: true, ...next.settings });
				}}
			/>
		</div>
		<div class="min-w-56 flex-1">
			<NumberControl
				label={m.video_editor_audio_eq_output()}
				value={eq.mixed ? null : settings.outputGainDb}
				defaultValue={0}
				min={AUDIO_EQ_GAIN_DB_MIN}
				max={AUDIO_EQ_GAIN_DB_MAX}
				step={0.1}
				unit="dB"
				{disabled}
				{...outputGesture}
			/>
		</div>
		<label class="flex items-center gap-2 text-xs text-[var(--video-editor-muted)]">
			{m.video_editor_audio_eq_enabled()}
			<EditorSwitch
				label={m.video_editor_audio_eq_enabled()}
				checked={eq.enabled}
				disabled={eq.locked}
				onchange={(next) => commit({ enabled: next })}
			/>
		</label>
	</div>

	{#if eq.mixed}
		<p class="text-xs text-[var(--video-editor-muted)]" role="status">
			{m.video_editor_audio_eq_mixed()}
			<button
				type="button"
				class="ms-1 underline underline-offset-2 hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
				onclick={() => commit({ enabled: true, ...settings })}
				>{m.video_editor_audio_eq_use_for_all()}</button
			>
		</p>
	{/if}

	<AudioEqCurveEditor
		{settings}
		{disabled}
		class={curveClass}
		onbegin={() => gesture.begin()}
		onlive={(patch) => gesture.live(patch)}
		oncommit={(patch) => gesture.commit(patch)}
		oncancel={() => gesture.cancel()}
	/>

	<div
		class="grid auto-cols-[minmax(8.5rem,1fr)] grid-flow-col gap-2 overflow-x-auto pb-1"
		role="list"
	>
		{#each BANDS as band (band.key)}
			{@const type = read(band.key, 'Type')}
			{@const on = Boolean(read(band.key, 'Enabled'))}
			<section
				role="listitem"
				class="flex min-w-0 flex-col gap-0.5 rounded-md border border-[var(--video-editor-border)] p-2 data-[off=true]:opacity-60"
				data-off={!on}
				data-eq-band={band.key}
				aria-label={band.label()}
			>
				<div class="flex items-center gap-1.5">
					<span class="min-w-0 flex-1 truncate text-xs font-medium text-[var(--video-editor-text)]"
						>{band.label()}</span
					>
					{#if bandModified(band.key)}
						<Tip label={m.editor_control_reset({ name: band.label() })}>
							{#snippet trigger(props)}
								<button
									{...props}
									type="button"
									class="grid size-[22px] place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
									aria-label={m.editor_control_reset({ name: band.label() })}
									{disabled}
									onclick={() => resetBand(band.key)}
									><ThemeIcon role="undo" class="size-3.5" /></button
								>
							{/snippet}
						</Tip>
					{/if}
					<EditorSwitch
						label={band.label()}
						checked={on}
						{disabled}
						onchange={(next) => commit({ [field(band.key, 'Enabled')]: next })}
					/>
				</div>
				<AppSelect
					class="h-[var(--editor-22,22px)] w-full rounded-[var(--editor-radius,5px)] px-1.5 text-xs md:data-[size=default]:h-[var(--editor-22,22px)] [@media(pointer:coarse)]:h-11"
					value={String(type)}
					options={band.types.map((value) => ({ value, label: eqFilterLabel(value) }))}
					ariaLabel={m.video_editor_audio_eq_filter_aria({ band: band.label() })}
					disabled={disabled || !on}
					onValueChange={(next) => commit({ [field(band.key, 'Type')]: next })}
				/>
				{@render cell(band, 'FrequencyHz', m.video_editor_audio_eq_band_frequency(), {
					min: 20,
					max: 20000,
					step: 1,
					precision: 0,
					unit: 'Hz'
				})}
				{#if band.slope && isPass(type)}
					<span class="pt-1 text-xs text-[var(--video-editor-muted)]"
						>{m.video_editor_audio_eq_slope()}</span
					>
					<SegmentedControl
						label={m.video_editor_audio_eq_slope_aria({ band: band.label() })}
						value={String(read(band.key, 'SlopeDbPerOct'))}
						options={AUDIO_EQ_SLOPE_OPTIONS.map((slope) => ({
							value: String(slope),
							label: String(slope),
							title: `${slope} dB/oct`
						}))}
						disabled={disabled || !on}
						onchange={(next) => commit({ [field(band.key, 'SlopeDbPerOct')]: Number(next) })}
					/>
				{:else}
					{@render cell(band, 'GainDb', m.video_editor_audio_eq_band_gain(), {
						min: AUDIO_EQ_GAIN_DB_MIN,
						max: AUDIO_EQ_GAIN_DB_MAX,
						step: 0.1,
						precision: 1,
						unit: 'dB',
						off: type === 'notch'
					})}
					{@render cell(band, 'Q', m.video_editor_audio_eq_band_width(), {
						min: AUDIO_EQ_Q_MIN,
						max: AUDIO_EQ_Q_MAX,
						step: 0.05,
						precision: 2,
						unit: 'Q'
					})}
				{/if}
			</section>
		{/each}
	</div>
</div>
