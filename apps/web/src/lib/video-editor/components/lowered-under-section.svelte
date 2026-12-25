<!--
	Music seen from its own side: which clips lower it while they play, and by how much. Those
	clips keep the setting, so their own "Lower other audio" shows the same values.
-->
<script lang="ts">
	import {
		EditorSwitch,
		NumberControl,
		Section,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { DUCKING_MIN_DB, normalizeAudioDucking } from '#lib/video-editor/audio/audio-ducking.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import {
		staticFieldGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import { sharedNumber } from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import {
		DEFAULT_DUCKING,
		lowersTrack,
		soundsOver
	} from '#lib/video-editor/timeline/actions/lower-under.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';

	let {
		items,
		isMusic,
		defaultOpen,
		onedit
	}: {
		items: TimelineItem[];
		/** Music offers this before anything lowers it. */
		isMusic: boolean;
		defaultOpen: boolean;
		onedit: () => void;
	} = $props();

	const lowers = (item: TimelineItem) => items.some((own) => lowersTrack(item, own.trackId));
	const over = $derived(soundsOver(items));
	const lowering = $derived(over.filter(lowers));
	/** One row per track, so an interview cut into a hundred clips stays one line. */
	const rows = $derived(
		timelineStore.tracks.flatMap((track) => {
			const clips = over.filter((item) => item.trackId === track.id);
			if (clips.length === 0) return [];
			const names = [...new Set(clips.map((item) => item.label))];
			return [{ id: track.id, clips, label: names.join(', ') }];
		})
	);
	const amount = $derived(
		sharedNumber(lowering, (item) => normalizeAudioDucking(item.audioDucking)!.duckOthersDb)
	);
	const amountGesture = staticFieldGesture(
		{ items: () => lowering, onedit: () => onedit() },
		'UPDATE_CLIP_AUDIO_DUCKING',
		(value, item) => {
			const duckOthersDb = Math.min(-1, Math.max(DUCKING_MIN_DB, value));
			return { audioDucking: { ...DEFAULT_DUCKING, ...item.audioDucking, duckOthersDb } };
		}
	);

	function toggle(enabled: boolean, clips?: readonly TimelineItem[]): void {
		void editorCommands.invoke('audio.lowerUnder', {
			itemIds: items.map(({ id }) => id),
			enabled,
			...(clips && { overItemIds: clips.map(({ id }) => id) })
		});
	}
</script>

{#if lowering.length > 0 || (isMusic && over.length > 0)}
	<Section
		id="inspector.lowered-under"
		label={m.video_editor_lower_under()}
		summary={lowering.length > 0 ? `${amount ?? m.common_mixed()} dB` : undefined}
		canExpand={lowering.length > 0}
		onexpandblocked={() => toggle(true)}
		{defaultOpen}
	>
		{#snippet actions()}
			<EditorSwitch
				label={m.video_editor_lower_under()}
				checked={lowering.length > 0}
				disabled={over.length > 0 && targetsLocked(over)}
				onchange={(next) => toggle(next)}
			/>
		{/snippet}
		<div class="flex flex-col px-2.5">
			<NumberControl
				label={m.video_editor_duck_amount()}
				disabled={targetsLocked(lowering)}
				value={amount}
				defaultValue={DEFAULT_DUCKING.duckOthersDb}
				min={-30}
				max={-1}
				step={1}
				unit="dB"
				{...amountGesture}
			/>
			<p class="pt-1.5 pb-0.5 text-xs text-[var(--video-editor-muted)]">
				{m.video_editor_lowered_by()}
			</p>
			{#each rows as row (row.id)}
				{@const active = row.clips.filter(lowers).length}
				<SwitchRow
					label={row.label}
					checked={active === row.clips.length ? true : active === 0 ? false : null}
					disabled={targetsLocked(row.clips)}
					onchange={(next) => toggle(next, row.clips)}
				/>
			{/each}
		</div>
	</Section>
{/if}
