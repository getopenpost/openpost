<script lang="ts">
	import AppSelect from '#lib/components/app-select.svelte';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { onDestroy, onMount } from 'svelte';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { m } from '#lib/paraglide/messages.js';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import { captureSnapshot } from '#lib/video-editor/timeline/commands/snapshot.svelte.ts';
	import type { TimelineSnapshot } from '#lib/video-editor/timeline/commands/types.ts';
	import {
		activeMixerTrackIds,
		readMixerMasterLevels,
		readMixerTrackLevels,
		setMixerMaster,
		setMixerTrackPreviewGain
	} from '#lib/video-editor/audio/audio-mixer.ts';
	import type { StereoMeterLevels } from '#lib/video-editor/audio/audio-mixer-routing.ts';
	import {
		MIXER_MAX_DB,
		MIXER_MIN_DB,
		advanceMeterBallistics,
		createMeterBallistics,
		formatMixerDb,
		meterLevelToPercent,
		mixerDbToFaderPercent,
		mixerDbToGain,
		mixerFaderPercentToDb,
		mixerGainToDb,
		type MeterBallistics
	} from '#lib/video-editor/audio/mixer-utils.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { isTrackEffectivelyLocked } from '#lib/video-editor/timeline/utils/track-groups.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { defineEditorCommand } from '#lib/video-editor/commands/types.ts';
	import type { AudioEqSettings } from '#lib/video-editor/audio/types.ts';
	import { eqTargetsEqual } from '#lib/video-editor/audio/eq-target.ts';
	import { eqWindow } from '#lib/video-editor/audio/eq-window.svelte.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import {
		appendResolvedAudioEqSources,
		isAudioEqStageActive
	} from '#lib/video-editor/audio/audio-eq.ts';
	import type {
		MixCheckResult,
		MixIssue,
		MixTargetPreset
	} from '#lib/video-editor/audio/mix-check.ts';
	import { applyMixFixCommandsAtomic } from '#lib/video-editor/commands/mix-check-commands.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { voiceoverRecorder } from '#lib/video-editor/recorder/voiceover-recorder.svelte.ts';
	import { createExportableSequences } from '#lib/video-editor/export/exportable-sequences.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { captureSourceTranscriptStorage } from '#lib/video-editor/workspace-fs/source-transcripts.ts';
	import { isAbortError } from '#lib/errors.ts';

	type FaderTarget = { kind: 'track'; trackId: string } | { kind: 'master' };
	interface FaderGesture {
		target: FaderTarget;
		pointerId: number;
		element: HTMLElement;
		before: TimelineSnapshot;
		startDb: number;
		draftDb: number;
		offsetPercent: number;
	}

	interface MeterDomRefs {
		leftFill?: HTMLElement;
		rightFill?: HTMLElement;
		leftPeak?: HTMLElement;
		rightPeak?: HTMLElement;
		clip?: HTMLElement;
	}
	type MeterRef = { key: string; slot: keyof MeterDomRefs };

	const SCALE_MARKS = [12, 0, -12, -24, -36, -48, -60] as const;
	const MASTER_TARGET = { kind: 'master' } as const;
	const METER_SETTLE_EPSILON = 0.001;
	let root = $state<HTMLElement | null>(null);
	let gesture: FaderGesture | null = null;
	let queuedPointerY: number | null = null;
	let faderAnimationFrame: number | null = null;
	let meterAnimationFrame: number | null = null;
	let lastMeterPaint = 0;
	const meterStates = new Map<string, MeterBallistics>();
	const meterRefs = new Map<string, MeterDomRefs>();
	const activeTrackIdSet = new Set<string>();
	const metersActive = $derived(
		editorSession.isPlaying || voiceoverRecorder.status === 'recording'
	);
	let mixTarget = $state<MixTargetPreset>('social');
	let mixCheckResult = $state<MixCheckResult | null>(null);
	let mixCheckError = $state<string | null>(null);
	let mixChecking = $state(false);
	let mixCheckController: AbortController | null = null;

	function formatMixIssue(issue: MixIssue): string {
		switch (issue.kind) {
			case 'clipping':
				return m.video_editor_mixer_issue_clipping({ peak: issue.maxOverDb.toFixed(1) });
			case 'true_peak':
				return m.video_editor_mixer_issue_true_peak({
					peak: issue.truePeakDb.toFixed(1),
					ceiling: issue.ceilingDb.toFixed(1)
				});
			case 'loudness_below':
				return m.video_editor_mixer_issue_loudness_below({
					delta: issue.deltaLu.toFixed(1),
					target: issue.targetLufs.toFixed(0)
				});
			case 'loudness_above':
				return m.video_editor_mixer_issue_loudness_above({
					delta: issue.deltaLu.toFixed(1),
					target: issue.targetLufs.toFixed(0)
				});
			case 'silent_channel':
				return issue.channel === 'left'
					? m.video_editor_mixer_issue_silent_left()
					: m.video_editor_mixer_issue_silent_right();
			case 'both_silent':
				return m.video_editor_mixer_issue_both_silent();
			case 'sudden_jumps':
				return m.video_editor_mixer_issue_sudden_jumps({ count: String(issue.count) });
			case 'music_too_loud':
				return m.video_editor_mixer_issue_music_too_loud({
					diff: issue.differenceDb.toFixed(1),
					margin: String(issue.recommendedMarginDb)
				});
		}
	}

	function mixSummaryLine(result: MixCheckResult): string {
		if (result.integrated_lufs === null) return m.video_editor_mixer_no_audio();
		const parts = [`${result.integrated_lufs.toFixed(1)} LUFS`];
		if (result.true_peak_dbtp !== null) parts.push(`${result.true_peak_dbtp.toFixed(1)} dBTP`);
		if (result.within_target) parts.push(m.video_editor_mixer_mix_ok());
		else if (result.issue_details[0]) parts.push(formatMixIssue(result.issue_details[0]));
		return parts.join(' · ');
	}

	async function runMixCheck(): Promise<void> {
		if (mixChecking) {
			mixCheckController?.abort();
			return;
		}
		if (!editorSession.project) return;
		const activeId = sequenceStore.activeSequenceId;
		const exportable = createExportableSequences(
			$state.snapshot(editorSession.project),
			captureSnapshot(),
			activeId
		).find((entry) => entry.id === activeId);
		if (!exportable) return;
		mixCheckController?.abort();
		const controller = new AbortController();
		mixCheckController = controller;
		mixChecking = true;
		mixCheckError = null;
		try {
			const { checkSequenceMix } = await import('#lib/video-editor/audio/mix-check.ts');
			mixCheckResult = await checkSequenceMix(exportable.project, {
				target: mixTarget,
				transcriptStorage: captureSourceTranscriptStorage(editorSession.storageWorkspaceId),
				signal: controller.signal
			});
		} catch (error) {
			if (!isAbortError(error)) {
				mixCheckError = m.video_editor_mixer_check_failed();
			}
		} finally {
			if (mixCheckController === controller) {
				mixCheckController = null;
				mixChecking = false;
			}
		}
	}

	async function applyMixFixes(): Promise<void> {
		const commands = mixCheckResult?.commands ?? [];
		if (commands.length === 0) return;
		mixCheckError = null;
		const applied = await applyMixFixCommandsAtomic(commands);
		if (!applied.ok) {
			mixCheckError = m.video_editor_mixer_fix_failed({
				reason: applied.error ?? m.video_editor_command_reason_unavailable()
			});
			return;
		}
		await runMixCheck();
	}

	const companionKey = (item: TimelineItem) =>
		`${item.mediaId}:${item.linkedGroupId}:${item.from}:${item.durationInFrames}`;
	// Linked audio companions play a video's sound on their own track.
	const companions = $derived(
		new Set(
			timelineStore.items
				.filter((item) => item.type === 'audio' && item.linkedGroupId)
				.map(companionKey)
		)
	);

	/** A clip that plays sound on its own track. */
	function carriesAudio(item: TimelineItem): boolean {
		if (item.disabled) return false;
		if (item.type === 'audio') return true;
		if (item.type !== 'video' || item.audioDetached || !item.mediaId) return false;
		if (item.linkedGroupId && companions.has(companionKey(item))) return false;
		return mediaPool.get(item.mediaId)?.hasAudio !== false;
	}

	// Every track that carries audio gets a strip, so the voice in a video is mixable too.
	const audioTracks = $derived(
		timelineStore.tracks
			.filter(
				(track) =>
					!track.isGroup &&
					(track.kind === 'audio' ||
						(timelineStore.itemsByTrackId.get(track.id) ?? []).some(carriesAudio))
			)
			.toSorted((left, right) => left.order - right.order)
	);

	function targetDb(target: FaderTarget): number {
		if (target.kind === 'master') return timelineStore.masterVolumeDb;
		return mixerGainToDb(
			timelineStore.tracks.find((track) => track.id === target.trackId)?.volume ?? 1
		);
	}

	function targetKey(target: FaderTarget): string {
		return target.kind === 'master' ? 'master' : target.trackId;
	}

	function setFaderVisual(target: FaderTarget, db: number): void {
		if (!root) return;
		const key = CSS.escape(targetKey(target));
		const knob = root.querySelector<HTMLElement>(`[data-fader-knob="${key}"]`);
		const readout = root.querySelector<HTMLElement>(`[data-fader-readout="${key}"]`);
		if (knob) knob.style.bottom = `${mixerDbToFaderPercent(db)}%`;
		if (readout) readout.textContent = formatMixerDb(db);
		// Pointer drags bypass Svelte's reactive aria bindings, so keep the
		// slider semantics in sync manually like the keyboard path does.
		const slider = knob?.parentElement;
		if (slider?.getAttribute('role') === 'slider') {
			slider.setAttribute('aria-valuenow', String(db));
			slider.setAttribute('aria-valuetext', `${formatMixerDb(db)} dB`);
		}
	}

	function previewFader(target: FaderTarget, startDb: number, db: number): void {
		setFaderVisual(target, db);
		if (target.kind === 'master') {
			setMixerMaster(db, timelineStore.masterMuted);
			return;
		}
		const draftGain = mixerDbToGain(db);
		setMixerTrackPreviewGain(target.trackId, draftGain);
	}

	function dbAtPointer(element: HTMLElement, clientY: number, offsetPercent: number): number {
		const rect = element.getBoundingClientRect();
		if (rect.height <= 0) return 0;
		const pointerPercent = ((rect.bottom - clientY) / rect.height) * 100;
		return (
			Math.round(
				mixerFaderPercentToDb(Math.min(100, Math.max(0, pointerPercent + offsetPercent))) * 10
			) / 10
		);
	}

	function flushFaderFrame(): void {
		faderAnimationFrame = null;
		if (!gesture || queuedPointerY === null) return;
		gesture.draftDb = dbAtPointer(gesture.element, queuedPointerY, gesture.offsetPercent);
		queuedPointerY = null;
		previewFader(gesture.target, gesture.startDb, gesture.draftDb);
	}

	function queueFaderPointer(clientY: number): void {
		queuedPointerY = clientY;
		if (faderAnimationFrame === null) {
			faderAnimationFrame = requestAnimationFrame(flushFaderFrame);
		}
	}

	function startFader(event: PointerEvent, target: FaderTarget): void {
		if (gesture) cancelFader();
		// SAFETY: startFader is bound to the fader element; currentTarget is that HTMLElement.
		const element = event.currentTarget as HTMLElement;
		const startDb = targetDb(target);
		const rect = element.getBoundingClientRect();
		const pointerPercent =
			rect.height > 0 ? ((rect.bottom - event.clientY) / rect.height) * 100 : 0;
		const startPercent = mixerDbToFaderPercent(startDb);
		const distancePx = (Math.abs(startPercent - pointerPercent) / 100) * rect.height;
		gesture = {
			target,
			pointerId: event.pointerId,
			element,
			before: captureSnapshot(),
			startDb,
			draftDb: startDb,
			offsetPercent: distancePx <= 14 ? startPercent - pointerPercent : 0
		};
		element.setPointerCapture(event.pointerId);
		queueFaderPointer(event.clientY);
		event.preventDefault();
	}

	function moveFader(event: PointerEvent): void {
		if (!gesture || gesture.pointerId !== event.pointerId) return;
		queueFaderPointer(event.clientY);
	}

	function commitTrackVolume(trackId: string, db: number, before?: TimelineSnapshot): void {
		const apply = () => {
			timelineStore._setTracks(
				timelineStore.tracks.map((track) =>
					track.id === trackId ? { ...track, volume: mixerDbToGain(db) } : track
				)
			);
		};
		if (before) {
			apply();
			commandHistory.addUndoEntry(
				{ type: 'UPDATE_TRACK_VOLUME', payload: { trackId, volumeDb: db } },
				before
			);
		} else {
			commandHistory.execute(
				{ type: 'UPDATE_TRACK_VOLUME', payload: { trackId, volumeDb: db } },
				apply
			);
		}
	}

	function commitMasterVolume(db: number, before?: TimelineSnapshot): void {
		const apply = () => timelineStore._setMasterVolumeDb(db);
		if (before) {
			apply();
			commandHistory.addUndoEntry(
				{ type: 'UPDATE_MASTER_VOLUME', payload: { volumeDb: db } },
				before
			);
		} else {
			commandHistory.execute({ type: 'UPDATE_MASTER_VOLUME' }, apply);
		}
	}

	function finishFader(event: PointerEvent): void {
		if (!gesture || gesture.pointerId !== event.pointerId) return;
		queuedPointerY = event.clientY;
		if (faderAnimationFrame !== null) cancelAnimationFrame(faderAnimationFrame);
		flushFaderFrame();
		const finished = gesture;
		gesture = null;
		if (finished.element.hasPointerCapture(event.pointerId)) {
			finished.element.releasePointerCapture(event.pointerId);
		}
		if (finished.target.kind === 'master') {
			commitMasterVolume(finished.draftDb, finished.before);
			setMixerMaster(finished.draftDb, timelineStore.masterMuted);
		} else {
			commitTrackVolume(finished.target.trackId, finished.draftDb, finished.before);
			setMixerTrackPreviewGain(finished.target.trackId, mixerDbToGain(finished.draftDb));
		}
	}

	function cancelFader(): void {
		if (!gesture) return;
		if (faderAnimationFrame !== null) cancelAnimationFrame(faderAnimationFrame);
		faderAnimationFrame = null;
		queuedPointerY = null;
		const cancelled = gesture;
		gesture = null;
		if (cancelled.element.hasPointerCapture(cancelled.pointerId)) {
			cancelled.element.releasePointerCapture(cancelled.pointerId);
		}
		setFaderVisual(cancelled.target, cancelled.startDb);
		if (cancelled.target.kind === 'master') {
			setMixerMaster(timelineStore.masterVolumeDb, timelineStore.masterMuted);
		} else {
			setMixerTrackPreviewGain(cancelled.target.trackId, mixerDbToGain(cancelled.startDb));
		}
	}

	function resetFader(target: FaderTarget): void {
		if (target.kind === 'master') {
			commitMasterVolume(0);
			setMixerMaster(0, timelineStore.masterMuted);
		} else {
			commitTrackVolume(target.trackId, 0);
			setMixerTrackPreviewGain(target.trackId, 1);
		}
	}

	function keyboardFader(event: KeyboardEvent, target: FaderTarget): void {
		let next: number | null = null;
		const current = targetDb(target);
		const step = event.shiftKey ? 0.1 : 1;
		if (event.key === 'ArrowUp' || event.key === 'ArrowRight') next = current + step;
		if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') next = current - step;
		if (event.key === 'PageUp') next = current + 6;
		if (event.key === 'PageDown') next = current - 6;
		if (event.key === 'Home') next = MIXER_MIN_DB;
		if (event.key === 'End') next = MIXER_MAX_DB;
		if (event.key === '0') next = 0;
		if (next === null) return;
		event.preventDefault();
		next = Math.min(MIXER_MAX_DB, Math.max(MIXER_MIN_DB, Math.round(next * 10) / 10));
		if (target.kind === 'master') {
			commitMasterVolume(next);
			setMixerMaster(next, timelineStore.masterMuted);
		} else {
			commitTrackVolume(target.trackId, next);
		}
	}

	function updateTrackFlag(trackId: string, flag: 'muted' | 'solo'): void {
		const track = timelineStore.tracks.find((candidate) => candidate.id === trackId);
		if (!track || isTrackEffectivelyLocked(trackId, timelineStore.tracks)) return;
		commandHistory.execute(
			{ type: flag === 'muted' ? 'UPDATE_TRACK_MUTE' : 'UPDATE_TRACK_SOLO', payload: { trackId } },
			() =>
				timelineStore._setTracks(
					timelineStore.tracks.map((candidate) =>
						candidate.id === trackId ? { ...candidate, [flag]: !candidate[flag] } : candidate
					)
				)
		);
	}

	function toggleMasterMute(): void {
		commandHistory.execute({ type: 'UPDATE_MASTER_MUTE' }, () =>
			timelineStore._setMasterMuted(!timelineStore.masterMuted)
		);
		setMixerMaster(timelineStore.masterVolumeDb, timelineStore.masterMuted);
	}

	function eqIsActive(settings?: AudioEqSettings): boolean {
		return appendResolvedAudioEqSources(undefined, settings).some(isAudioEqStageActive);
	}

	function toggleEq(target: { kind: 'track'; trackId: string } | { kind: 'master' }): void {
		eqWindow.toggle(target);
	}

	function eqOpen(target: { kind: 'track'; trackId: string } | { kind: 'master' }): boolean {
		return eqTargetsEqual(eqWindow.target, target);
	}

	function bindMeterRef(node: HTMLElement, initial: MeterRef) {
		let current = initial;
		const attach = (target: MeterRef) => {
			let entry = meterRefs.get(target.key);
			if (!entry) {
				entry = {};
				meterRefs.set(target.key, entry);
			}
			entry[target.slot] = node;
		};
		const detach = (target: MeterRef) => {
			const entry = meterRefs.get(target.key);
			if (!entry || entry[target.slot] !== node) return;
			delete entry[target.slot];
			if (
				!entry.leftFill &&
				!entry.rightFill &&
				!entry.leftPeak &&
				!entry.rightPeak &&
				!entry.clip
			) {
				meterRefs.delete(target.key);
			}
		};
		attach(current);
		return {
			update(next: MeterRef) {
				if (next.key === current.key && next.slot === current.slot) return;
				detach(current);
				current = next;
				attach(current);
			},
			destroy() {
				detach(current);
			}
		};
	}

	function paintMeter(key: string, state: MeterBallistics, now: number): void {
		const refs = meterRefs.get(key);
		if (!refs) return;
		if (refs.leftFill) refs.leftFill.style.height = `${meterLevelToPercent(state.left)}%`;
		if (refs.rightFill) refs.rightFill.style.height = `${meterLevelToPercent(state.right)}%`;
		if (refs.leftPeak) refs.leftPeak.style.bottom = `${meterLevelToPercent(state.peakLeft)}%`;
		if (refs.rightPeak) refs.rightPeak.style.bottom = `${meterLevelToPercent(state.peakRight)}%`;
		if (refs.clip) refs.clip.dataset.active = String(state.clippedUntil > now);
	}

	function meterHasEnergy(state: MeterBallistics, now: number): boolean {
		return (
			state.left > METER_SETTLE_EPSILON ||
			state.right > METER_SETTLE_EPSILON ||
			state.peakLeft > METER_SETTLE_EPSILON ||
			state.peakRight > METER_SETTLE_EPSILON ||
			state.clippedUntil > now
		);
	}

	function startMeterLoop(): void {
		if (meterAnimationFrame !== null) return;
		lastMeterPaint = 0;
		meterAnimationFrame = requestAnimationFrame(meterFrame);
	}

	function stopMeterLoop(): void {
		if (meterAnimationFrame === null) return;
		cancelAnimationFrame(meterAnimationFrame);
		meterAnimationFrame = null;
	}

	function stepMeter(key: string, now: number, levels?: StereoMeterLevels): MeterBallistics {
		let state = meterStates.get(key);
		if (!state) {
			state = createMeterBallistics();
			meterStates.set(key, state);
		}
		advanceMeterBallistics(state, levels?.left ?? 0, levels?.right ?? 0, now);
		paintMeter(key, state, now);
		return state;
	}

	function stepTrackMeters(live: boolean, now: number): boolean {
		activeTrackIdSet.clear();
		if (live) {
			for (const id of activeMixerTrackIds()) activeTrackIdSet.add(id);
		}
		let anyEnergy = false;
		for (const { id } of audioTracks) {
			const levels = activeTrackIdSet.has(id) ? readMixerTrackLevels(id) : undefined;
			const state = stepMeter(id, now, levels);
			if (!live && meterHasEnergy(state, now)) anyEnergy = true;
		}
		return anyEnergy;
	}

	function meterFrame(now: number): void {
		meterAnimationFrame = null;
		if (lastMeterPaint > 0 && now - lastMeterPaint < 32) {
			meterAnimationFrame = requestAnimationFrame(meterFrame);
			return;
		}
		lastMeterPaint = now;
		const live = metersActive;
		const tracksHaveEnergy = stepTrackMeters(live, now);
		const master = stepMeter('master', now, live ? readMixerMasterLevels() : undefined);

		if (live || tracksHaveEnergy || meterHasEnergy(master, now)) {
			meterAnimationFrame = requestAnimationFrame(meterFrame);
		} else {
			for (const state of meterStates.values()) state.lastTime = 0;
		}
	}

	$effect(() => {
		if (metersActive) {
			startMeterLoop();
			return;
		}
		// When playback/recording pauses, keep a decay pass running only if any meter has energy.
		const now = performance.now();
		for (const state of meterStates.values()) {
			if (meterHasEnergy(state, now)) {
				startMeterLoop();
				return;
			}
		}
		stopMeterLoop();
	});

	// Escape cancels a fader drag wherever focus is (the EQ window owns its own Escape).
	const cancelCommand = defineEditorCommand({
		id: 'mixer.cancel',
		label: m.common_cancel,
		scope: 'timeline',
		keys: ['escape'],
		target: 'any',
		enabled: () => gesture !== null || m.common_cancel(),
		run: () => {
			cancelFader();
			return { ok: true };
		}
	});

	onMount(() => {
		const unregister = editorCommands.register([cancelCommand]);
		setMixerMaster(timelineStore.masterVolumeDb, timelineStore.masterMuted);
		return unregister;
	});

	onDestroy(() => {
		cancelFader();
		mixCheckController?.abort();
		stopMeterLoop();
	});
</script>

{#snippet meterBars(key: string)}
	<div class="flex w-3 gap-px" aria-hidden="true">
		{#each ['left', 'right'] as const as channel}
			<div class="meter-well">
				<div
					use:bindMeterRef={{ key, slot: `${channel}Fill` }}
					data-meter-fill={key}
					data-channel={channel}
					class="meter-fill"
				></div>
				<div
					use:bindMeterRef={{ key, slot: `${channel}Peak` }}
					data-meter-peak={key}
					data-channel={channel}
					class="meter-peak"
				></div>
			</div>
		{/each}
	</div>
{/snippet}

{#snippet mixCheckBar()}
	<div
		class="editor-density flex min-h-7 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-[var(--video-editor-border)] px-2 py-1 text-xs"
		data-mixer-check-bar
	>
		<AppSelect
			size="xs"
			class="w-auto shrink-0"
			value={mixTarget}
			options={[
				{ value: 'social', label: m.video_editor_mixer_target_social() },
				{ value: 'broadcast', label: m.video_editor_mixer_target_broadcast() }
			]}
			ariaLabel={m.video_editor_mixer_target_label()}
			onValueChange={(next) => {
				mixTarget = next === 'broadcast' ? 'broadcast' : 'social';
				mixCheckResult = null;
			}}
		/>
		<button
			type="button"
			class="editor-tool shrink-0 bg-[var(--video-editor-control)] font-medium text-[var(--video-editor-text)]"
			onclick={runMixCheck}
		>
			{mixChecking ? m.common_cancel() : m.video_editor_mixer_check_mix()}
		</button>
		<span
			class="editor-density-nums min-w-0 flex-1 truncate font-mono text-xs text-[var(--video-editor-muted)]"
			role="status"
			aria-live="polite"
			data-mixer-check-readout
		>
			{#if mixChecking}
				{m.video_editor_enhance_voice_measuring()}
			{:else if mixCheckError}
				{mixCheckError}
			{:else if mixCheckResult}
				{mixSummaryLine(mixCheckResult)}
			{/if}
		</span>
		{#if !mixChecking && mixCheckResult && mixCheckResult.commands.length > 0}
			<button
				type="button"
				class="editor-tool shrink-0 border-[var(--video-editor-focus-border)] bg-[var(--video-editor-selection)] font-medium text-[var(--video-editor-selection-text)]"
				onclick={applyMixFixes}
			>
				{m.video_editor_mixer_fix_mix()}
			</button>
		{/if}
	</div>
{/snippet}

<section
	bind:this={root}
	class="relative flex h-full flex-col border-y border-[var(--video-editor-border)] bg-[var(--video-editor-panel)]"
	aria-label={m.video_editor_mixer()}
	data-audio-mixer
>
	{@render mixCheckBar()}
	<div class="flex min-h-0 min-w-0 flex-1 overflow-x-auto overscroll-x-contain px-2 py-2">
		<div class="relative me-1 w-6 shrink-0" aria-hidden="true">
			{#each SCALE_MARKS as mark}
				<span
					class="absolute end-0 -translate-y-1/2 font-mono text-xs text-[var(--video-editor-muted)] tabular-nums"
					style:bottom={`${mixerDbToFaderPercent(mark)}%`}>{mark}</span
				>
			{/each}
		</div>

		{#each audioTracks as track (track.id)}
			{@const db = mixerGainToDb(track.volume ?? 1)}
			{@const target = { kind: 'track', trackId: track.id } as const}
			{@const locked = isTrackEffectivelyLocked(track.id, timelineStore.tracks)}
			<div class="channel-strip" data-mixer-track={track.id}>
				<div class="flex min-w-0 items-center gap-1">
					<TruncatedText text={track.name} as="span" class="min-w-0 flex-1 text-xs font-medium" />
					{#if locked}
						<Tip label={m.video_editor_mixer_track_locked()}>
							{#snippet trigger(props)}
								<span {...props} class="inline-flex shrink-0">
									<ThemeIcon role="lock" class="size-3 text-[var(--video-editor-muted)]" />
								</span>
							{/snippet}
						</Tip>
					{/if}
				</div>
				<div class="grid grid-cols-3 gap-1">
					<button
						type="button"
						class="channel-button"
						data-active={track.solo}
						aria-pressed={track.solo}
						aria-label={track.solo
							? m.video_editor_mixer_track_unsolo({ name: track.name })
							: m.video_editor_mixer_track_solo({ name: track.name })}
						disabled={locked}
						onclick={() => updateTrackFlag(track.id, 'solo')}>S</button
					>
					<button
						type="button"
						class="channel-button"
						data-active={track.muted}
						aria-pressed={track.muted}
						aria-label={track.muted
							? m.video_editor_mixer_track_unmute({ name: track.name })
							: m.video_editor_mixer_track_mute({ name: track.name })}
						disabled={locked}
						onclick={() => updateTrackFlag(track.id, 'muted')}>M</button
					>
					<button
						type="button"
						class="channel-button px-1"
						data-active={eqIsActive(track.audioEq)}
						aria-pressed={eqOpen({ kind: 'track', trackId: track.id })}
						aria-label={`${m.video_editor_audio_eq_title()}: ${track.name}`}
						disabled={locked}
						onclick={() => toggleEq({ kind: 'track', trackId: track.id })}>EQ</button
					>
				</div>
				<div class="flex min-h-0 flex-1 justify-center gap-2">
					{@render meterBars(track.id)}
					<div
						class="fader disabled:cursor-not-allowed disabled:opacity-40"
						class:pointer-events-none={locked}
						role="slider"
						aria-orientation="vertical"
						tabindex={locked ? -1 : 0}
						aria-label={m.video_editor_mixer_track_volume({ name: track.name })}
						aria-valuemin={MIXER_MIN_DB}
						aria-valuemax={MIXER_MAX_DB}
						aria-valuenow={db}
						aria-valuetext={`${formatMixerDb(db)} dB`}
						onpointerdown={(event) => startFader(event, target)}
						onpointermove={moveFader}
						onpointerup={finishFader}
						onpointercancel={cancelFader}
						onlostpointercapture={cancelFader}
						ondblclick={() => resetFader(target)}
						onkeydown={(event) => keyboardFader(event, target)}
					>
						<div class="fader-rail"></div>
						<div class="fader-unity" style:bottom={`${mixerDbToFaderPercent(0)}%`}></div>
						<div
							class="fader-knob"
							data-fader-knob={track.id}
							style:bottom={`${mixerDbToFaderPercent(db)}%`}
						></div>
					</div>
				</div>
				<div class="flex items-center justify-center gap-1">
					<span class="db-readout" data-fader-readout={track.id}>{formatMixerDb(db)}</span>
					<Tip label={m.video_editor_mixer_clipping()}>
						{#snippet trigger(props)}
							<span
								{...props}
								use:bindMeterRef={{ key: track.id, slot: 'clip' }}
								class="clip-light"
								data-meter-clip={track.id}
								data-active="false"
							></span>
						{/snippet}
					</Tip>
				</div>
			</div>
		{/each}

		<div class="channel-strip master-strip" data-mixer-master>
			<div class="truncate text-xs font-semibold">
				{m.video_editor_mixer_master()}
			</div>
			<div class="grid grid-cols-2 gap-1">
				<button
					type="button"
					class="channel-button"
					data-active={timelineStore.masterMuted}
					aria-pressed={timelineStore.masterMuted}
					aria-label={timelineStore.masterMuted
						? m.video_editor_mixer_master_unmute()
						: m.video_editor_mixer_master_mute()}
					onclick={toggleMasterMute}>M</button
				>
				<button
					type="button"
					class="channel-button px-1"
					data-active={eqIsActive(timelineStore.busAudioEq)}
					aria-pressed={eqOpen({ kind: 'master' })}
					aria-label={`${m.video_editor_audio_eq_title()}: ${m.video_editor_mixer_master()}`}
					onclick={() => toggleEq({ kind: 'master' })}>EQ</button
				>
			</div>
			<div class="flex min-h-0 flex-1 justify-center gap-2">
				{@render meterBars('master')}
				<div
					class="fader"
					role="slider"
					aria-orientation="vertical"
					tabindex="0"
					aria-label={m.video_editor_mixer_master_volume()}
					aria-valuemin={MIXER_MIN_DB}
					aria-valuemax={MIXER_MAX_DB}
					aria-valuenow={timelineStore.masterVolumeDb}
					aria-valuetext={`${formatMixerDb(timelineStore.masterVolumeDb)} dB`}
					onpointerdown={(event) => startFader(event, MASTER_TARGET)}
					onpointermove={moveFader}
					onpointerup={finishFader}
					onpointercancel={cancelFader}
					onlostpointercapture={cancelFader}
					ondblclick={() => resetFader(MASTER_TARGET)}
					onkeydown={(event) => keyboardFader(event, MASTER_TARGET)}
				>
					<div class="fader-rail"></div>
					<div class="fader-unity" style:bottom={`${mixerDbToFaderPercent(0)}%`}></div>
					<div
						class="fader-knob"
						data-fader-knob="master"
						style:bottom={`${mixerDbToFaderPercent(timelineStore.masterVolumeDb)}%`}
					></div>
				</div>
			</div>
			<div class="flex items-center justify-center gap-1">
				<span class="db-readout" data-fader-readout="master"
					>{formatMixerDb(timelineStore.masterVolumeDb)}</span
				>
				<Tip label={m.video_editor_mixer_clipping()}>
					{#snippet trigger(props)}
						<span
							{...props}
							use:bindMeterRef={{ key: 'master', slot: 'clip' }}
							class="clip-light"
							data-meter-clip="master"
							data-active="false"
						></span>
					{/snippet}
				</Tip>
			</div>
		</div>
	</div>
</section>

<style>
	.channel-strip {
		display: flex;
		width: 5.5rem;
		min-width: 5.5rem;
		flex-direction: column;
		gap: 0.3rem;
		border-right: 1px solid var(--video-editor-border);
		padding: 0 0.45rem;
	}
	.master-strip {
		margin-left: 0.25rem;
		border-right: 0;
		border-left: 1px solid var(--video-editor-focus-border);
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text);
	}
	.channel-button {
		min-height: 1.75rem;
		min-width: 1.75rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.25rem;
		background: var(--video-editor-control);
		font-size: 0.625rem;
		font-weight: 700;
		color: var(--video-editor-muted);
	}
	.channel-button[data-active='true'] {
		border-color: var(--video-editor-focus-border);
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text);
	}
	.channel-button:focus-visible,
	.fader:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	.channel-button:disabled {
		opacity: 0.4;
	}
	.fader {
		position: relative;
		width: 2.75rem;
		min-height: 5.5rem;
		cursor: ns-resize;
		touch-action: none;
		user-select: none;
	}
	.fader-rail {
		position: absolute;
		inset-block: 0.45rem;
		left: 50%;
		width: 2px;
		transform: translateX(-50%);
		background: var(--video-editor-border);
	}
	.fader-unity {
		position: absolute;
		left: 0.35rem;
		right: 0.35rem;
		height: 1px;
		background: color-mix(in oklch, var(--video-editor-text) 45%, transparent);
	}
	.fader-knob {
		position: absolute;
		left: 50%;
		width: 2.35rem;
		height: 0.85rem;
		transform: translate(-50%, 50%);
		border: 1px solid var(--video-editor-border);
		border-radius: 0.2rem;
		background: var(--video-editor-field-text);
		box-shadow: 0 1px 3px var(--video-editor-shadow);
	}
	.fader-knob::after {
		position: absolute;
		top: 50%;
		left: 0.2rem;
		right: 0.2rem;
		height: 1px;
		content: '';
		background: var(--video-editor-field);
	}
	.meter-well {
		position: relative;
		flex: 1;
		overflow: hidden;
		border-radius: 1px;
		background: var(--video-editor-meter-well);
	}
	.meter-fill {
		position: absolute;
		inset-inline: 0;
		bottom: 0;
		height: 0;
		background: linear-gradient(
			to top,
			var(--video-editor-meter-low) 0 72%,
			var(--video-editor-meter-mid) 72% 88%,
			var(--video-editor-meter-high) 88%
		);
		mask-image: repeating-linear-gradient(to top, #000 0 3px, transparent 3px 4px);
	}
	.meter-peak {
		position: absolute;
		inset-inline: 0;
		bottom: 0;
		height: 2px;
		background: var(--video-editor-meter-peak);
	}
	.db-readout {
		min-width: 2.5rem;
		font-family: ui-monospace, monospace;
		font-size: 0.625rem;
		font-variant-numeric: tabular-nums;
		text-align: right;
		color: var(--video-editor-muted);
	}
	.clip-light {
		width: 0.4rem;
		height: 0.4rem;
		border-radius: 999px;
		background: var(--video-editor-meter-clip-idle);
	}
	:global(.clip-light[data-active='true']) {
		background: var(--video-editor-meter-high);
		box-shadow: 0 0 5px var(--video-editor-meter-high);
	}
	@media (pointer: coarse) {
		.channel-button,
		.fader {
			min-width: 2.75rem;
			min-height: 2.75rem;
		}
	}
</style>
