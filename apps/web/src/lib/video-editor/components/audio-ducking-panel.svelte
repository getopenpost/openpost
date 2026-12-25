<!-- Lower other audio while these clips play: amount, attack, release and which tracks. -->
<script lang="ts">
	import {
		EditorSwitch,
		NumberControl,
		Section,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { AudioDuckingSettings, TimelineItem } from '#lib/video-editor/project/types.ts';
	import {
		DUCKING_DEFAULT_ATTACK_SEC,
		DUCKING_DEFAULT_RELEASE_SEC,
		DUCKING_MAX_ATTACK_SEC,
		DUCKING_MAX_RELEASE_SEC,
		DUCKING_MIN_DB,
		normalizeAudioDucking
	} from '#lib/video-editor/audio/audio-ducking.ts';
	import {
		staticFieldGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import { sharedNumber, sharedValue } from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import { execute } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import {
		DEFAULT_DUCKING,
		duckingWithTracks,
		lowersTrack
	} from '#lib/video-editor/timeline/actions/lower-under.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const DEFAULT_DUCK_DB = DEFAULT_DUCKING.duckOthersDb;

	const locked = $derived(targetsLocked(items));
	const settingsOf = (item: TimelineItem) => normalizeAudioDucking(item.audioDucking) ?? null;
	const enabled = $derived(sharedValue(items, (item) => settingsOf(item) !== null));
	const duckDb = $derived(
		sharedNumber(items, (item) => settingsOf(item)?.duckOthersDb ?? DEFAULT_DUCK_DB)
	);
	const attack = $derived(
		sharedNumber(items, (item) => settingsOf(item)?.attackSec ?? DUCKING_DEFAULT_ATTACK_SEC)
	);
	const release = $derived(
		sharedNumber(items, (item) => settingsOf(item)?.releaseSec ?? DUCKING_DEFAULT_RELEASE_SEC)
	);
	const ownTracks = $derived(new Set(items.map((item) => item.trackId)));
	const tracks = $derived(
		timelineStore.tracks
			.filter((track) => !track.isGroup && !ownTracks.has(track.id))
			.toSorted((left, right) => left.order - right.order)
	);

	function write(command: string, next: (item: TimelineItem) => AudioDuckingSettings | undefined) {
		if (locked) return;
		const updates = items.map((item) => ({ id: item.id, patch: { audioDucking: next(item) } }));
		execute(command, () => timelineStore._updateItems(updates));
		onedit();
	}

	function setEnabled(next: boolean): void {
		write('UPDATE_CLIP_AUDIO_DUCKING', (item) =>
			next ? (settingsOf(item) ?? { ...DEFAULT_DUCKING }) : undefined
		);
	}

	function fieldGesture(
		field: 'duckOthersDb' | 'attackSec' | 'releaseSec',
		clamp: (value: number) => number
	) {
		return staticFieldGesture(
			{ items: () => items, onedit: () => onedit() },
			'UPDATE_CLIP_AUDIO_DUCKING',
			(value, item) => {
				const current = settingsOf(item) ?? DEFAULT_DUCKING;
				const safe = clamp(value);
				return current[field] === safe ? null : { audioDucking: { ...current, [field]: safe } };
			}
		);
	}

	const amountGesture = fieldGesture('duckOthersDb', (value) =>
		Math.min(-1, Math.max(DUCKING_MIN_DB, value))
	);
	const attackGesture = fieldGesture('attackSec', (value) =>
		Math.min(DUCKING_MAX_ATTACK_SEC, Math.max(0, value))
	);
	const releaseGesture = fieldGesture('releaseSec', (value) =>
		Math.min(DUCKING_MAX_RELEASE_SEC, Math.max(0, value))
	);

	function ducksTrack(item: TimelineItem, trackId: string): boolean {
		return settingsOf(item) === null || lowersTrack(item, trackId);
	}

	function setTrack(trackId: string, next: boolean): void {
		write('UPDATE_CLIP_AUDIO_DUCKING', (item) => duckingWithTracks(item, [trackId], next));
	}
</script>

<Section
	id="inspector.ducking"
	label={m.video_editor_duck_title()}
	summary={enabled === null
		? m.common_mixed()
		: enabled
			? `${duckDb ?? m.common_mixed()} dB`
			: undefined}
	canExpand={enabled !== false}
	onexpandblocked={() => setEnabled(true)}
	{defaultOpen}
>
	{#snippet actions()}
		<EditorSwitch
			label={m.video_editor_duck_title()}
			checked={enabled}
			disabled={locked}
			onchange={setEnabled}
		/>
	{/snippet}
	<div class="flex flex-col px-2.5">
		{#if enabled !== false}
			<NumberControl
				label={m.video_editor_duck_amount()}
				disabled={locked}
				value={duckDb}
				defaultValue={DEFAULT_DUCK_DB}
				min={-30}
				max={-1}
				step={1}
				unit="dB"
				{...amountGesture}
			/>
			<NumberControl
				label={m.video_editor_duck_attack()}
				tooltip={m.video_editor_duck_attack_hint()}
				disabled={locked}
				value={attack}
				defaultValue={DUCKING_DEFAULT_ATTACK_SEC}
				min={0}
				max={1}
				step={0.01}
				unit="s"
				{...attackGesture}
			/>
			<NumberControl
				label={m.video_editor_duck_release()}
				tooltip={m.video_editor_duck_release_hint()}
				disabled={locked}
				value={release}
				defaultValue={DUCKING_DEFAULT_RELEASE_SEC}
				min={0}
				max={2}
				step={0.01}
				unit="s"
				{...releaseGesture}
			/>
			{#if tracks.length > 0}
				<p class="pt-1.5 pb-0.5 text-xs text-[var(--video-editor-muted)]">
					{m.video_editor_duck_targets()}
				</p>
				{#each tracks as track (track.id)}
					<SwitchRow
						label={track.name}
						checked={sharedValue(items, (item) => ducksTrack(item, track.id))}
						disabled={locked}
						onchange={(next) => setTrack(track.id, next)}
					/>
				{/each}
			{/if}
		{/if}
	</div>
</Section>
