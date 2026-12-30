<!-- Audio-bearing preview layer synchronized to the editor clock. -->
<script lang="ts">
	import { loudnessAnalysis } from '../audio/loudness-analysis.svelte';
	import { untrack } from 'svelte';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { playhead } from '#lib/video-editor/preview/playhead.svelte.ts';
	import { resolvePreviewItemAt } from '#lib/video-editor/preview/fast-resolve.ts';
	import {
		PAUSED_AUDIO_CUE_MS,
		SeekScheduler,
		seekDriftExceeded
	} from '#lib/video-editor/preview/seek-throttle.ts';
	import { previewPlaybackSettings } from '#lib/video-editor/preview/playback-settings.svelte.ts';
	import {
		previewItemVolume,
		previewItemSourceVolume,
		previewTrackGain,
		previewItemVolumeWithFade
	} from '#lib/video-editor/preview/playback-settings.ts';
	import { audioCrossfadeGainAtFrame } from '#lib/video-editor/audio/transition-crossfade.ts';
	import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
	import { frameToSourceSeconds } from '#lib/video-editor/media/render-plan.ts';
	import {
		playbackRateAtTimelineOffset,
		timelineOffsetToSourceFrame
	} from '#lib/video-editor/timeline/source-time-map.ts';
	import { audioClipFadeGainAtFrame } from '#lib/video-editor/media/clip-fades.ts';
	import {
		decodedPreviewAudio,
		previewAudioContext,
		reversedPreviewAudio
	} from '#lib/video-editor/audio/reverse-preview-audio.ts';
	import {
		previewAudioEqStagesForTimeline,
		requiresProcessedPreviewAudioForTimeline
	} from '#lib/video-editor/audio/preview-processing.ts';
	import { resolveNoiseReductionSettings } from '#lib/video-editor/audio/audio-noise-reduction.ts';
	import { loudnessNormalizationGainDb } from '#lib/video-editor/audio/loudness.ts';
	import { voiceStageSettings } from '#lib/video-editor/audio/voice-enhance.ts';
	import { voicePreviewAudio, voicePreviewRange } from '#lib/video-editor/audio/voice-preview.ts';
	import { prepareNoiseReducedPreviewAudio } from '#lib/video-editor/audio/audio-noise-reduction-preview.ts';
	import {
		createPreviewClipAudioGraph,
		rampPreviewClipGain,
		setPreviewClipEq,
		setPreviewAudioEffects,
		setPreviewClipLoudness,
		type PreviewClipAudioGraph
	} from '#lib/video-editor/audio/preview-audio-graph.ts';
	import { getAudioEffects } from '#lib/video-editor/audio/audio-effects.ts';
	import type { AudioEffect } from '#lib/video-editor/audio/audio-effects.ts';
	import {
		getAudioPitchRatioFromSemitones,
		getAudioPitchShiftSemitones
	} from '#lib/video-editor/audio/audio-pitch.ts';
	import {
		ensureSoundTouchPreviewWorkletLoaded,
		SOUND_TOUCH_PREVIEW_PROCESSOR_NAME
	} from '#lib/video-editor/audio/soundtouch-preview-worklet.ts';
	import { prepareAudioBufferForSoundTouchPreview } from '#lib/video-editor/audio/soundtouch-preview-buffer.ts';
	import type { ResolvedAudioEqSettings } from '#lib/video-editor/audio/types.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { isAc3AudioCodec } from '@openpost/editor-shared/media';
	import {
		getShuttleMediaPlaybackRate,
		isReverseShuttleRate
	} from '#lib/video-editor/preview/shuttle.ts';
	import { createReverseShuttleScheduler } from '#lib/video-editor/audio/reverse-shuttle-scheduler.ts';
	import { createPreviewAudioOutput } from '#lib/video-editor/audio/preview-audio-output.svelte.ts';
	import { mixerDbToGain } from '#lib/video-editor/audio/mixer-utils.ts';
	import {
		mixEntryDuckGainAtTime,
		type MixEntryDuckWindow
	} from '#lib/video-editor/audio/audio-ducking.ts';

	let {
		item,
		url,
		duckWindows = []
	}: {
		item: TimelineItem;
		url?: string | null;
		duckWindows?: MixEntryDuckWindow[];
	} = $props();
	let audio = $state<HTMLAudioElement | null>(null);
	let reverseBuffer = $state<AudioBuffer | null>(null);
	let reverseBufferEnd = $state(0);
	let reverseSource: AudioBufferSourceNode | null = null;
	let reverseGain = $state.raw<GainNode | null>(null);
	let reverseStartedAt = 0;
	let reverseStartedOffset = 0;
	let reverseEndOffset = 0;
	let reversePlaybackRate = 1;
	let processedNode = $state<AudioWorkletNode | null>(null);
	let processedGraph = $state.raw<PreviewClipAudioGraph | null>(null);
	let processedSampleRate = 0;
	let processedStartedAt = 0;
	let processedStartedFrame = 0;
	let processedDirection: -1 | 1 = 1;
	let processedPlaying = false;
	let processedPlaybackRate = 1;
	let shuttleScheduler: ReturnType<typeof createReverseShuttleScheduler> | null = null;
	let shuttleGainNode = $state.raw<GainNode | null>(null);

	const hasVolumeKeyframes = $derived(Boolean(item.keyframes?.volume?.frames?.length));
	const resolved = $derived(hasVolumeKeyframes ? resolvePreviewItemAt(item, playhead.frame) : item);
	const hasAudioTransition = $derived(
		transitionsStore.list.some(
			(transition) => transition.fromItemId === item.id || transition.toItemId === item.id
		)
	);
	const hasClipFades = $derived(
		(item.audioFadeIn ?? 0) > 0 || (item.audioFadeOut ?? 0) > 0 || Boolean(item.audioFadeOffsets)
	);
	const hasDuckWindows = $derived(
		(item.type === 'video' || item.type === 'audio') && duckWindows.length > 0
	);
	const audioCodec = $derived(item.mediaId ? mediaPool.get(item.mediaId)?.audioCodec : undefined);
	const unsupportedAudio = $derived(
		item.mediaId ? mediaPool.get(item.mediaId)?.audioCodecSupported === false : false
	);
	const needsProcessing = $derived(
		requiresProcessedPreviewAudioForTimeline(
			item,
			timelineStore.tracks,
			timelineStore.busAudioEq
		) || isAc3AudioCodec(audioCodec)
	);
	const audioEffectsForPreview = $derived(getAudioEffects(item));
	const noiseReductionSettings = $derived(resolveNoiseReductionSettings(item));
	const previewLoudness = $derived(
		item.audioLoudness
			? {
					gainDb: loudnessNormalizationGainDb(
						loudnessAnalysis.levelOf(item),
						item.audioLoudness.targetLufs
					),
					ceilingDb: item.audioLoudness.ceilingDb
				}
			: null
	);
	const voiceRange = $derived.by(() => {
		const settings = voiceStageSettings(item);
		if (!settings || !item.mediaId) return undefined;
		const [start, end] = [item.from, item.from + item.durationInFrames]
			.map((frame) => frameToSourceSeconds(item, frame, editorSession.fps))
			.toSorted((left, right) => left - right);
		return {
			mediaId: item.mediaId,
			audioStreamIndex: item.audioStreamIndex,
			strength: settings.strength,
			...voicePreviewRange(start!, end!)
		};
	});
	const processingSignature = $derived(
		JSON.stringify({
			speed: item.speed ?? 1,
			speedRamp: item.speedRamp,
			pitch: getAudioPitchShiftSemitones(item),
			eqStages: previewAudioEqStagesForTimeline(
				item,
				timelineStore.tracks,
				timelineStore.busAudioEq
			),
			effects: audioEffectsForPreview,
			noiseReduction: noiseReductionSettings,
			voice: voiceRange
		})
	);
	const baseVolume = $derived(
		previewItemSourceVolume(resolved, previewPlaybackSettings.volume, previewPlaybackSettings.muted)
	);
	const output = createPreviewAudioOutput({
		media: () => audio,
		trackId: () => item.trackId,
		trackGain: () => previewTrackGain(item.trackId, timelineStore.tracks),
		sources: () => [reverseGain, shuttleGainNode, processedGraph?.outputGainNode]
	});
	const fallbackVolume = $derived(
		previewItemVolume(
			resolved,
			timelineStore.tracks,
			previewPlaybackSettings.volume,
			previewPlaybackSettings.muted
		) * (timelineStore.masterMuted ? 0 : mixerDbToGain(timelineStore.masterVolumeDb))
	);
	const crossfadeGain = $derived(
		hasAudioTransition
			? audioCrossfadeGainAtFrame(
					resolved,
					playhead.frame,
					transitionsStore.list,
					timelineStore.itemById
				)
			: 1
	);
	const clipFadeGain = $derived(
		hasClipFades ? audioClipFadeGainAtFrame(resolved, playhead.frame, timelineStore.fps) : 1
	);
	const duckGain = $derived.by(() => {
		if (!hasDuckWindows) return 1;
		const timeSeconds = playhead.frame / editorSession.fps;
		return mixEntryDuckGainAtTime(
			timeSeconds,
			{ itemId: item.id, trackId: item.trackId },
			duckWindows
		);
	});
	const volume = $derived(
		previewItemVolumeWithFade(baseVolume, crossfadeGain, clipFadeGain) * duckGain
	);
	const fallbackDuckGain = $derived(duckGain);
	// fallbackVolume already includes track/master gain, so apply duck separately
	const duckedFallbackVolume = $derived(fallbackVolume * fallbackDuckGain);

	function stopReverseSource(): void {
		if (!reverseSource) return;
		reverseSource.onended = null;
		try {
			reverseSource.stop();
		} catch {
			// A source can finish between the guard and stop call.
		}
		reverseSource.disconnect();
		reverseGain?.disconnect();
		reverseSource = null;
		reverseGain = null;
	}

	function startReverseSource(offsetSeconds: number, speed: number, durationSeconds: number): void {
		const buffer = reverseBuffer;
		if (!buffer || offsetSeconds < 0 || offsetSeconds >= buffer.duration || durationSeconds <= 0) {
			stopReverseSource();
			return;
		}
		stopReverseSource();
		const context = previewAudioContext();
		const source = context.createBufferSource();
		const gain = context.createGain();
		source.buffer = buffer;
		source.playbackRate.value = speed;
		gain.gain.value = volume;
		source.connect(gain);
		source.onended = () => {
			if (reverseSource !== source) return;
			source.disconnect();
			gain.disconnect();
			reverseSource = null;
			reverseGain = null;
		};
		reverseSource = source;
		reverseGain = gain;
		reverseStartedOffset = offsetSeconds;
		reverseEndOffset = offsetSeconds + durationSeconds;
		reverseStartedAt = context.currentTime;
		reversePlaybackRate = speed;
		void context
			.resume()
			.then(() => {
				if (reverseSource !== source) return;
				reverseStartedAt = context.currentTime;
				source.start(0, offsetSeconds, durationSeconds);
			})
			.catch(() => {
				if (reverseSource === source) stopReverseSource();
			});
	}

	function seekProcessed(frame: number, playing: boolean): void {
		const node = processedNode;
		const graph = processedGraph;
		if (!node || !graph || processedSampleRate <= 0) return;
		const sourceFrame = Math.max(
			0,
			Math.round(frameToSourceSeconds(item, frame, editorSession.fps) * processedSampleRate)
		);
		const direction: -1 | 1 = item.isReversed ? -1 : 1;
		node.port.postMessage({ type: 'seek', frame: sourceFrame, direction });
		node.port.postMessage({ type: 'set-playing', playing });
		processedStartedAt = graph.context.currentTime;
		processedStartedFrame = sourceFrame;
		processedDirection = direction;
		processedPlaying = playing;
	}

	$effect(() => {
		if (reverseGain) reverseGain.gain.value = volume;
		if (processedGraph) rampPreviewClipGain(processedGraph, volume);
		if (shuttleGainNode) shuttleGainNode.gain.value = volume;
		if (output.mediaGain) output.mediaGain.gain.value = needsProcessing ? 0 : volume;
		else if (audio) audio.volume = Math.min(1, needsProcessing ? 0 : duckedFallbackVolume);
	});

	$effect(() => {
		const transportRate = editorSession.playbackRate;
		const isPlaying = editorSession.isPlaying;
		const sourceUrl = url;
		if (!isPlaying || !isReverseShuttleRate(transportRate) || !sourceUrl || unsupportedAudio) {
			shuttleScheduler?.dispose();
			shuttleScheduler = null;
			if (shuttleGainNode) {
				shuttleGainNode.disconnect();
				shuttleGainNode = null;
			}
			return;
		}
		let stale = false;
		const abort = new AbortController();
		void processingSignature;
		const noiseSettings = untrack(() => noiseReductionSettings);
		const graph = processedGraph;
		// Stop authored-reverse and processed forward paths before starting shuttle grains
		stopReverseSource();
		processedNode?.port.postMessage({ type: 'set-playing', playing: false });
		processedPlaying = false;
		if (output.mediaGain) output.mediaGain.gain.value = 0;
		else if (audio && !audio.paused) audio.pause();
		void decodedPreviewAudio(sourceUrl, audioCodec)
			.then(async (decoded) => {
				if (stale) return;
				const buffer = await prepareNoiseReducedPreviewAudio(decoded, noiseSettings, abort.signal);
				if (stale) return;
				const context = previewAudioContext();
				// Route through clip graph when processing is required to preserve EQ
				// Pitch is intentionally bypassed for reverse grains (unity playbackRate)
				let destination: AudioNode;
				if (needsProcessing && graph) {
					destination = graph.sourceInputNode;
				} else {
					const gain = context.createGain();
					gain.gain.value = volume;
					shuttleGainNode = gain;
					destination = gain;
				}
				const scheduler = createReverseShuttleScheduler({
					context,
					buffer,
					bufferStartSeconds: 0,
					getSourceTimeAtOffset: (offset) =>
						timelineOffsetToSourceFrame(
							item,
							playhead.frame - item.from + offset * editorSession.playbackRate * editorSession.fps,
							editorSession.fps
						) / (item.sourceFps && item.sourceFps > 0 ? item.sourceFps : editorSession.fps),
					getTransportRate: () => editorSession.playbackRate,
					getGain: () => 1,
					destination
				});
				shuttleScheduler = scheduler;
				scheduler.start();
			})
			.catch(() => undefined);
		return () => {
			stale = true;
			abort.abort();
			shuttleScheduler?.dispose();
			shuttleScheduler = null;
			if (shuttleGainNode) {
				shuttleGainNode.disconnect();
				shuttleGainNode = null;
			}
		};
	});

	$effect(() => {
		const sourceUrl = url;
		if (!item.isReversed || !sourceUrl || needsProcessing) {
			reverseBuffer = null;
			stopReverseSource();
			return;
		}
		const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : editorSession.fps;
		const startSeconds = (item.sourceStart ?? 0) / sourceFps;
		const endSeconds =
			(item.sourceEnd ??
				(item.sourceStart ?? 0) +
					(item.durationInFrames / editorSession.fps) * (item.speed ?? 1) * sourceFps) / sourceFps;
		let stale = false;
		reverseBuffer = null;
		void reversedPreviewAudio(sourceUrl, startSeconds, endSeconds, audioCodec)
			.then((window) => {
				if (stale) return;
				reverseBufferEnd = window.endFrame / window.buffer.sampleRate;
				reverseBuffer = window.buffer;
			})
			.catch((error) => {
				if (stale) return;
				reverseBuffer = null;
				stopReverseSource();
				console.warn('Reversed audio preview could not be decoded.', error);
			});
		return () => {
			stale = true;
			stopReverseSource();
		};
	});

	$effect(() => {
		const sourceUrl = url;
		const shouldProcess = needsProcessing;
		// SAFETY: processingSignature is produced locally from this typed object.
		const settings = JSON.parse(processingSignature) as {
			speed: number;
			pitch: number;
			eqStages: ResolvedAudioEqSettings[];
			effects: AudioEffect[];
			noiseReduction: import('#lib/video-editor/audio/audio-noise-reduction.ts').ResolvedAudioNoiseReductionSettings;
			voice?: import('#lib/video-editor/audio/voice-preview.ts').VoicePreviewRange;
		};
		if (!sourceUrl || !shouldProcess) {
			processedNode?.port.postMessage({ type: 'set-playing', playing: false });
			processedNode?.disconnect();
			processedGraph?.dispose();
			processedNode = null;
			processedGraph = null;
			processedPlaying = false;
			return;
		}
		let stale = false;
		const context = previewAudioContext();
		const graph = createPreviewClipAudioGraph({
			eqStageCount: Math.max(1, settings.eqStages.length),
			effects: settings.effects,
			loudness: untrack(() => previewLoudness),
			outputNode: null
		});
		if (!graph) return;
		processedGraph = graph;
		setPreviewClipEq(graph, settings.eqStages);
		setPreviewAudioEffects(graph, settings.effects);
		rampPreviewClipGain(
			graph,
			untrack(() => volume),
			context.currentTime,
			0
		);
		const previewAbort = new AbortController();
		void Promise.all([
			ensureSoundTouchPreviewWorkletLoaded(context),
			settings.voice
				? voicePreviewAudio(settings.voice, previewAbort.signal)
				: decodedPreviewAudio(sourceUrl, audioCodec).then((buffer) => ({
						buffer,
						startSeconds: 0
					}))
		])
			.then(async ([loaded, { buffer: decoded, startSeconds }]) => {
				if (!loaded || stale || previewAbort.signal.aborted) return;
				const bufferForPreview = await prepareNoiseReducedPreviewAudio(
					decoded,
					settings.noiseReduction,
					previewAbort.signal
				);
				if (stale) return;
				const prepared = await prepareAudioBufferForSoundTouchPreview(
					bufferForPreview,
					context.sampleRate
				);
				if (stale) return;
				const node = new AudioWorkletNode(context, SOUND_TOUCH_PREVIEW_PROCESSOR_NAME, {
					numberOfInputs: 0,
					numberOfOutputs: 1,
					outputChannelCount: [2]
				});
				node.connect(graph.sourceInputNode);
				node.port.postMessage(
					{
						type: 'append-source',
						startFrame: Math.round(startSeconds * prepared.sampleRate),
						leftChannel: prepared.leftChannel.buffer,
						rightChannel: prepared.rightChannel.buffer,
						frameCount: prepared.frameCount,
						sampleRate: prepared.sampleRate
					},
					[prepared.leftChannel.buffer, prepared.rightChannel.buffer]
				);
				node.port.postMessage({ type: 'set-tempo', tempo: settings.speed });
				node.port.postMessage({
					type: 'set-pitch',
					pitch: getAudioPitchRatioFromSemitones(settings.pitch)
				});
				if (stale) {
					node.disconnect();
					return;
				}
				processedNode = node;
				processedSampleRate = prepared.sampleRate;
				seekProcessed(
					untrack(() => playhead.frame),
					editorSession.isPlaying
				);
				void context.resume().catch(() => undefined);
			})
			.catch((error) => {
				if (stale) return;
				processedNode?.port.postMessage({ type: 'set-playing', playing: false });
				processedNode?.disconnect();
				graph.dispose();
				processedNode = null;
				processedGraph = null;
				processedPlaying = false;
				console.warn('Processed audio preview could not be prepared.', error);
			});
		return () => {
			stale = true;
			previewAbort.abort();
			processedNode?.port.postMessage({ type: 'set-playing', playing: false });
			processedNode?.disconnect();
			graph.dispose();
			if (processedGraph === graph) processedGraph = null;
			processedNode = null;
			processedPlaying = false;
		};
	});

	$effect(() => {
		void audioEffectsForPreview;
		if (processedGraph) setPreviewAudioEffects(processedGraph, audioEffectsForPreview);
	});

	$effect(() => {
		const loudness = previewLoudness;
		if (processedGraph) setPreviewClipLoudness(processedGraph, loudness);
	});

	$effect(() => {
		const media = audio;
		if (!media) return;
		const scheduler = new SeekScheduler((target) => {
			media.currentTime = target;
		});
		let cueTimer: ReturnType<typeof setTimeout> | undefined;
		const sync = () => {
			const frame = untrack(() => playhead.frame);
			const speed = playbackRateAtTimelineOffset(item, frame - item.from, editorSession.fps);
			const transportRate = editorSession.playbackRate;
			const combinedRate = getShuttleMediaPlaybackRate(speed, Math.abs(transportRate));
			const shuttleRev = isReverseShuttleRate(transportRate) && editorSession.isPlaying;
			if (shuttleRev) {
				if (!media.paused) media.pause();
				stopReverseSource();
				if (needsProcessing) {
					processedNode?.port.postMessage({
						type: 'set-playing',
						playing: false
					});
					processedPlaying = false;
				}
				return;
			}
			if (needsProcessing) {
				if (!media.paused) media.pause();
				const graph = processedGraph;
				if (!graph || !processedNode || processedSampleRate <= 0) return;
				const playing = editorSession.isPlaying;
				const now = graph.context.currentTime;
				const elapsedFrames = processedPlaying
					? (now - processedStartedAt) * processedSampleRate * processedPlaybackRate
					: 0;
				const actualFrame =
					processedStartedFrame + (processedDirection < 0 ? -elapsedFrames : elapsedFrames);
				processedStartedAt = now;
				processedStartedFrame = actualFrame;
				processedPlaybackRate = combinedRate;
				processedNode.port.postMessage({
					type: 'set-tempo',
					tempo: combinedRate
				});
				if (!playing) {
					seekProcessed(frame, false);
					return;
				}
				const expectedFrame =
					frameToSourceSeconds(item, frame, editorSession.fps) * processedSampleRate;
				if (
					!processedPlaying ||
					processedDirection !== (item.isReversed ? -1 : 1) ||
					Math.abs(actualFrame - expectedFrame) > processedSampleRate * 0.08
				) {
					seekProcessed(frame, true);
				}
				return;
			}
			if (item.isReversed) {
				if (!media.paused) media.pause();
				if (!editorSession.isPlaying) {
					stopReverseSource();
					return;
				}
				const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : editorSession.fps;
				const sourceEnd =
					(item.sourceEnd ??
						(item.sourceStart ?? 0) +
							(item.durationInFrames / editorSession.fps) * speed * sourceFps) / sourceFps;
				const expectedOffset =
					reverseBufferEnd - sourceEnd + ((frame - item.from) / editorSession.fps) * speed;
				const remaining = Math.max(
					0,
					((item.from + item.durationInFrames - frame) / editorSession.fps) * speed
				);
				const context = previewAudioContext();
				const now = context.currentTime;
				const actualOffset = reverseSource
					? reverseStartedOffset + (now - reverseStartedAt) * reversePlaybackRate
					: Number.POSITIVE_INFINITY;
				if (
					Math.abs(actualOffset - expectedOffset) > 0.08 ||
					Math.abs(reverseEndOffset - (expectedOffset + remaining)) > 1 / context.sampleRate ||
					remaining === 0
				) {
					startReverseSource(expectedOffset, combinedRate, remaining);
				} else if (reverseSource) {
					reverseStartedOffset = actualOffset;
					reverseStartedAt = now;
					reversePlaybackRate = combinedRate;
					reverseSource.playbackRate.value = combinedRate;
				}
				return;
			}
			const sourceTime = frameToSourceSeconds(item, frame, editorSession.fps);
			const driftThreshold = 0.08 / Math.max(0.1, combinedRate);
			clearTimeout(cueTimer);
			if (!editorSession.isPlaying) {
				if (!media.paused) media.pause();
				// Seek once the playhead rests, so that playback starts in sync with the picture.
				cueTimer = setTimeout(() => {
					if (seekDriftExceeded(media.currentTime, sourceTime, driftThreshold))
						scheduler.request(sourceTime);
				}, PAUSED_AUDIO_CUE_MS);
				return;
			}
			const drift = Math.abs(media.currentTime - sourceTime);
			// Do not abort an in-flight audio seek unless the target jumped far away.
			if (seekDriftExceeded(media.currentTime, sourceTime, driftThreshold)) {
				if (!media.seeking || drift > 1.0) scheduler.request(sourceTime);
			}
			if (media.playbackRate !== combinedRate) media.playbackRate = combinedRate;
			if (media.paused && !shuttleRev) void media.play().catch(() => undefined);
		};
		sync();
		const offFrame = editorSession.clock.on('framechange', sync);
		const offPlay = editorSession.clock.on('play', sync);
		const offPause = editorSession.clock.on('pause', sync);
		const offRate = editorSession.clock.on('ratechange', sync);
		return () => {
			offFrame();
			offPlay();
			offPause();
			offRate();
			clearTimeout(cueTimer);
			scheduler.detach();
		};
	});
</script>

{#if url && !unsupportedAudio}
	<!-- svelte-ignore a11y_media_has_caption -- timeline audio has no visual caption -->
	<audio bind:this={audio} src={url}></audio>
{/if}
