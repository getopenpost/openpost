<!-- Export controls for container, quality, range, subtitles, progress, and cancel. -->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { canEncodeVideo, type VideoCodec } from 'mediabunny';
	import { m } from '$lib/paraglide/messages';
	import { formatBytes as formatByteSize } from '$lib/byte-size';
	import { Button, type ButtonVariant } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import AppSelect from '$lib/components/app-select.svelte';
	import type { Project } from '$lib/video-editor/project/types';
	import {
		defaultVideoCodec,
		supportedExportVideoCodecs,
		type RenderExportOptions,
		type RenderExportProgress,
		type RenderExportResult
	} from '$lib/video-editor/media/render-export';
	import {
		renderAudioExport,
		renderVideoExport,
		renderImageSequenceExport
	} from '$lib/video-editor/media/render-execution';
	import { mediaPool } from '$lib/video-editor/media/pool.svelte';
	import {
		assessExportPreflight,
		summarizePreflightSeverity,
		type ExportPreflightCheck
	} from '$lib/video-editor/media/export-preflight';
	import { ProtectedIcon, ThemeIcon } from '$lib/themes/icons';
	import { planInstantExport, type InstantSourceInfo } from '../export/instant-plan';
	import { probeInstantSources } from '../export/instant-sources';
	import { audioCodecToEncode, probeAudioEncoder, referencedMedia } from '../export/export-plan';
	import {
		buildRenderQueueJob,
		buildSegmentRenderQueueJobs,
		rangesFromFixedDuration,
		rangesFromMarkers,
		type RenderQueueRange
	} from '../export/render-queue-job';
	import { renderQueueStore, type RenderQueueJob } from '../export/render-queue-store';
	import {
		applyExportPreset,
		EXPORT_PRESETS,
		matchExportPreset,
		type ExportPresetId
	} from '../export/export-presets';
	import RenderQueuePanel from './render-queue-panel.svelte';
	import ExportChapters from './export-chapters.svelte';
	import { captureSnapshot } from '../timeline/commands/snapshot.svelte';
	import { sequenceStore } from '../sequences/sequence-store.svelte';
	import {
		createExportableSequences,
		type ExportableSequence
	} from '../export/exportable-sequences';
	import { formatMediaDuration } from '../media/library-view';
	import RenderProgress from './render-progress.svelte';
	import {
		sanitizeSequenceBaseName,
		getDirectoryPickerAvailable,
		canEncodeWebP,
		pickSequenceDirectory
	} from '$lib/video-editor/media/image-sequence-export';

	type ExportFormat =
		| NonNullable<RenderExportOptions['format']>
		| 'mp3'
		| 'aac'
		| 'wav'
		| 'png-sequence'
		| 'jpeg-sequence'
		| 'webp-sequence';
	type AudioExportFormat = 'mp3' | 'aac' | 'wav';
	type SequenceExportFormat = 'png-sequence' | 'jpeg-sequence' | 'webp-sequence';

	function isAudioExportFormat(value: ExportFormat): value is AudioExportFormat {
		return value === 'mp3' || value === 'aac' || value === 'wav';
	}

	function isSequenceExportFormat(value: ExportFormat): value is SequenceExportFormat {
		return value === 'png-sequence' || value === 'jpeg-sequence' || value === 'webp-sequence';
	}

	function isVideoExportFormat(
		value: ExportFormat
	): value is NonNullable<RenderExportOptions['format']> {
		return !isAudioExportFormat(value) && !isSequenceExportFormat(value);
	}

	let {
		project,
		disabled,
		compactTrigger = false,
		triggerClass = 'w-full',
		triggerLabel,
		responsiveTrigger = false,
		compactQueueTrigger = false,
		triggerVariant = 'secondary',
		ondone,
		onerror,
		probeCodec = canEncodeVideo,
		renderVideo = renderVideoExport,
		renderAudio = renderAudioExport,
		renderSequence = renderImageSequenceExport
	}: {
		project: Project | null;
		disabled?: boolean;
		compactTrigger?: boolean;
		triggerClass?: string;
		triggerLabel?: string;
		responsiveTrigger?: boolean;
		compactQueueTrigger?: boolean;
		triggerVariant?: ButtonVariant;
		ondone: (result: RenderExportResult) => void;
		onerror: (error: Error) => void;
		probeCodec?: typeof canEncodeVideo;
		renderVideo?: typeof renderVideoExport;
		renderAudio?: typeof renderAudioExport;
		renderSequence?: typeof renderImageSequenceExport;
	} = $props();

	let open = $state(false);
	let exportableSequences = $state<ExportableSequence[]>([]);
	let selectedSequenceId = $state<string | null>(null);
	let rendering = $state(false);
	// MP4/H.264 is what social platforms accept and it uses the hardware
	// encoder where one exists; VP9 encodes in software in most browsers.
	let format = $state<ExportFormat>('mp4');
	let quality = $state<NonNullable<RenderExportOptions['quality']>>('standard');
	let codec = $state<VideoCodec>('avc');
	let codecSupport = $state<Partial<Record<VideoCodec, boolean>>>({});
	let codecFallback = $state<{ from: VideoCodec; to: VideoCodec } | null>(null);
	let resolution = $state('source');
	let resolutionProjectId: string | null = null;
	let useRange = $state(false);
	let subtitleMode = $state<NonNullable<RenderExportOptions['subtitleMode']>>('burn');
	let sequenceDestination = $state<'directory' | 'zip'>(
		getDirectoryPickerAvailable() ? 'directory' : 'zip'
	);
	let progress = $state<RenderExportProgress | null>(null);
	let queueSubmissionError = $state<string | null>(null);
	let startedAt = $state<number | undefined>();
	let controller: AbortController | null = null;
	let codecProbeVersion = 0;
	let destroyed = false;
	const isAudioFormat = $derived(isAudioExportFormat(format));
	const isSequenceFormat = $derived(isSequenceExportFormat(format));
	let webpSupported = $state<boolean | undefined>(undefined);
	const videoFormat = $derived(isVideoExportFormat(format) ? format : null);
	const activePreset = $derived(
		videoFormat ? matchExportPreset({ format: videoFormat, codec, quality, resolution }) : null
	);
	const selectedSequence = $derived(
		exportableSequences.find(({ id }) => id === selectedSequenceId) ?? exportableSequences[0]
	);
	const exportProject = $derived(selectedSequence?.project ?? project);
	const exportTimeline = $derived(exportProject?.timeline);
	const codecs = $derived(videoFormat ? supportedExportVideoCodecs(videoFormat) : []);
	const formatOptions = $derived([
		{ value: 'mp4', label: 'MP4' },
		{ value: 'mov', label: 'MOV' },
		{ value: 'webm', label: 'WebM' },
		{ value: 'mkv', label: 'MKV' },
		{ value: 'png-sequence', label: m.video_editor_export_format_png_sequence() },
		{ value: 'jpeg-sequence', label: m.video_editor_export_format_jpeg_sequence() },
		{ value: 'webp-sequence', label: m.video_editor_export_format_webp_sequence() },
		{ value: 'mp3', label: `${m.video_editor_export_audio_only()}: MP3` },
		{ value: 'aac', label: `${m.video_editor_export_audio_only()}: AAC` },
		{ value: 'wav', label: `${m.video_editor_export_audio_only()}: WAV` }
	]);
	const qualityOptions = $derived([
		{ value: 'draft', label: m.video_editor_export_quality_draft() },
		{ value: 'standard', label: m.video_editor_export_quality_standard() },
		{ value: 'high', label: m.video_editor_export_quality_high() }
	]);
	$effect(() => {
		void format;
		if (format === 'webp-sequence' && webpSupported === undefined) {
			void canEncodeWebP().then((supported) => {
				if (!destroyed) webpSupported = supported;
			});
		}
	});
	const resolutionOptions = $derived([
		{
			value: 'source',
			label: exportProject
				? m.video_editor_export_sequence_resolution({
						width: exportProject.metadata.width,
						height: exportProject.metadata.height
					})
				: ''
		},
		{ value: '1920x1080', label: '1920 × 1080' },
		{ value: '1280x720', label: '1280 × 720' },
		{ value: '854x480', label: '854 × 480' }
	]);
	const subtitleOptions = $derived([
		{ value: 'none', label: m.video_editor_export_subtitles_none() },
		{ value: 'burn', label: m.video_editor_export_subtitles_burn() },
		{ value: 'sidecar', label: m.video_editor_export_subtitles_sidecar() },
		{ value: 'embedded', label: m.video_editor_export_subtitles_embedded() }
	]);
	const sequenceDestinationOptions = $derived([
		{ value: 'directory', label: m.video_editor_export_sequence_destination_directory() },
		{ value: 'zip', label: m.video_editor_export_sequence_destination_zip() }
	]);
	function jpegQualityFor(quality: string): number {
		switch (quality) {
			case 'draft':
				return 0.7;
			case 'high':
				return 0.98;
			default:
				return 0.92;
		}
	}

	function downloadBlob(blob: Blob, fileName: string): void {
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = fileName;
		anchor.click();
		setTimeout(() => URL.revokeObjectURL(url), 1_000);
	}
	const outputDimensions = $derived.by(() => {
		if (!exportProject) return { width: 1920, height: 1080 };
		const [width, height] =
			resolution === 'source'
				? [exportProject.metadata.width, exportProject.metadata.height]
				: resolution.split('x').map(Number);
		return {
			width: width ?? exportProject.metadata.width,
			height: height ?? exportProject.metadata.height
		};
	});
	const selectedRange = $derived.by(() => {
		if (
			useRange &&
			exportTimeline?.inPoint !== undefined &&
			exportTimeline.outPoint !== undefined
		) {
			return { startFrame: exportTimeline.inPoint, endFrame: exportTimeline.outPoint };
		}
		return selectedSequence
			? { startFrame: 0, endFrame: selectedSequence.durationInFrames }
			: undefined;
	});
	const mediaStatuses = $derived.by(() =>
		Object.fromEntries(mediaPool.order.map((id) => [id, mediaPool.entry(id)?.status]))
	);
	// Stream facts for instant export, probed once per source while the dialog is open.
	let instantSources = $state.raw<ReadonlyMap<string, InstantSourceInfo> | null>(null);
	let audioEncoderSupport = $state<Record<string, boolean>>({});
	const exportMedia = $derived(
		open && exportProject ? referencedMedia(exportProject, mediaPool.mediaList) : []
	);
	$effect(() => {
		const media = exportMedia;
		if (!open) return;
		let current = true;
		void probeInstantSources(media).then(
			(sources) => {
				if (current && !destroyed) instantSources = sources;
			},
			() => {
				if (current && !destroyed) instantSources = new Map();
			}
		);
		return () => {
			current = false;
		};
	});
	const instantPlan = $derived.by(() => {
		if (!exportProject || !instantSources || isSequenceFormat) return undefined;
		return planInstantExport({
			project: exportProject,
			media: mediaPool.mediaList,
			sources: instantSources,
			settings: {
				format,
				codec: videoFormat ? codec : undefined,
				width: outputDimensions.width,
				height: outputDimensions.height,
				range: selectedRange,
				subtitleMode
			}
		});
	});
	const audioCodecNeeded = $derived(audioCodecToEncode(format, instantPlan));
	$effect(() => {
		const audioCodec = audioCodecNeeded;
		if (!audioCodec || audioEncoderSupport[audioCodec] !== undefined) return;
		void probeAudioEncoder(audioCodec).then((supported) => {
			if (!destroyed) audioEncoderSupport = { ...audioEncoderSupport, [audioCodec]: supported };
		});
	});
	const preflight = $derived.by(() =>
		assessExportPreflight({
			settings: {
				format,
				codec: videoFormat ? codec : undefined,
				quality,
				width: outputDimensions.width,
				height: outputDimensions.height,
				subtitleMode,
				range: selectedRange,
				jpegQuality:
					isSequenceFormat && (format === 'jpeg-sequence' || format === 'webp-sequence')
						? jpegQualityFor(quality)
						: undefined
			},
			fps: exportProject?.metadata.fps ?? 30,
			projectWidth: exportProject?.metadata.width,
			projectHeight: exportProject?.metadata.height,
			items: exportTimeline?.items ?? [],
			tracks: exportTimeline?.tracks ?? [],
			transitions: exportTimeline?.transitions ?? [],
			codecSupported: videoFormat ? codecSupport[codec] : true,
			audioEncoderSupported: audioCodecNeeded ? audioEncoderSupport[audioCodecNeeded] : true,
			webpSupported,
			mediaStatuses,
			media: mediaPool.mediaList,
			hasRenderableBackground: selectedSequence?.hasRenderableBackground,
			workerAvailable: typeof Worker !== 'undefined',
			offlineAudioContextAvailable: 'OfflineAudioContext' in globalThis,
			codecFallback: videoFormat ? (codecFallback ?? undefined) : undefined,
			plan: instantPlan,
			streamingOutputAvailable: Boolean(globalThis.navigator?.storage?.getDirectory)
		})
	);
	const canOpenQueueMenu = $derived(
		!preflight.pending &&
			(preflight.canExport ||
				preflight.checks
					.filter((check) => check.severity === 'error')
					.every((check) => check.id === 'output-too-large'))
	);
	const visiblePreflightChecks = $derived(
		preflight.checks.filter((check) => check.severity !== 'ok').slice(0, 4)
	);
	const sequenceFilePattern = $derived.by(() => {
		if (!exportProject) return '';
		const base = sanitizeSequenceBaseName(exportProject.name);
		const total = Math.max(1, preflight.range.frameCount);
		const ext = format === 'png-sequence' ? 'png' : format === 'webp-sequence' ? 'webp' : 'jpg';
		return `${base}_${'0'.repeat(Math.max(5, String(total).length) - 1)}1.${ext}`;
	});

	$effect(() => {
		const selectedFormat = videoFormat;
		const selectedResolution = resolution;
		if (!selectedFormat || !exportProject) return;
		const probeVersion = ++codecProbeVersion;
		codecSupport = {};
		const [width, height] =
			selectedResolution === 'source'
				? [exportProject.metadata.width, exportProject.metadata.height]
				: selectedResolution.split('x').map(Number);
		const availableCodecs = supportedExportVideoCodecs(selectedFormat);
		if (!availableCodecs.includes(codec)) codec = defaultVideoCodec(selectedFormat);
		const requestFormat = selectedFormat;
		void Promise.all(
			availableCodecs.map(
				async (candidate) => [candidate, await probeCodec(candidate, { width, height })] as const
			)
		).then((results) => {
			if (destroyed || probeVersion !== codecProbeVersion || videoFormat !== requestFormat) return;
			codecSupport = Object.fromEntries(results);
			if (codecSupport[codec] === false) {
				const fallback = results.find(([, supported]) => supported)?.[0];
				if (fallback) {
					codecFallback = { from: codec, to: fallback };
					codec = fallback;
				}
			}
		});
	});

	function formatBytes(bytes: number): string {
		return formatByteSize(bytes, { base: 'iec' }) ?? '—';
	}

	function preflightMessage(check: ExportPreflightCheck): string {
		switch (check.id) {
			case 'empty-range':
				return m.video_editor_preflight_empty_range();
			case 'no-renderable-content':
				return m.video_editor_preflight_no_content();
			case 'no-audible-content':
				return m.video_editor_preflight_no_audio();
			case 'missing-media':
				return m.video_editor_preflight_missing_media({ count: check.count ?? 0 });
			case 'video-codec-checking':
				return m.video_editor_preflight_codec_checking();
			case 'video-codec-unavailable':
				return m.video_editor_preflight_codec_unavailable({ codec: codec.toUpperCase() });
			case 'video-codec-fallback':
				return m.video_editor_preflight_codec_fallback({
					from: check.fromCodec ?? '',
					to: check.toCodec ?? ''
				});
			case 'worker-unavailable-fallback':
				return m.video_editor_preflight_worker_unavailable();
			case 'worker-animated-image-fallback':
				return m.video_editor_preflight_animated_image_fallback();
			case 'worker-audio-context-fallback':
				return m.video_editor_preflight_audio_context_fallback();
			case 'image-encode-checking':
				return m.video_editor_preflight_image_encode_checking();
			case 'image-encode-unavailable':
				return m.video_editor_preflight_image_encode_unavailable();
			case 'subtitle-burn-fallback':
				return m.video_editor_preflight_subtitle_fallback({ format: format.toUpperCase() });
			case 'instant-checking':
				return m.video_editor_preflight_instant_checking();
			case 'instant-export':
				return m.video_editor_preflight_instant();
			case 'instant-video':
				return m.video_editor_preflight_instant_video();
			case 'audio-encoder-checking':
				return m.video_editor_preflight_audio_encoder_checking();
			case 'audio-encoder-unavailable':
				return m.video_editor_preflight_audio_encoder_unavailable({
					codec: (audioCodecNeeded ?? '').toUpperCase()
				});
			case 'long-render':
				return m.video_editor_preflight_long_render({ minutes: check.minutes ?? 0 });
			case 'output-too-large':
				return m.video_editor_preflight_too_large({
					size: formatBytes(check.sizeBytes ?? 0)
				});
			default:
				return '';
		}
	}

	function setFormat(value: string): void {
		codecFallback = null;
		switch (value) {
			case 'mp4':
			case 'mov':
			case 'webm':
			case 'mkv':
			case 'png-sequence':
			case 'jpeg-sequence':
			case 'webp-sequence':
			case 'mp3':
			case 'aac':
			case 'wav':
				format = value;
		}
	}

	function setQuality(value: string): void {
		if (value === 'draft' || value === 'standard' || value === 'high') quality = value;
	}

	function applyPreset(id: ExportPresetId): void {
		if (rendering) return;
		const preset = applyExportPreset(id);
		codecFallback = null;
		format = preset.format;
		codec = preset.codec;
		quality = preset.quality;
		resolution = preset.resolution;
	}

	function presetLabel(id: ExportPresetId): string {
		switch (id) {
			case 'master':
				return m.video_editor_export_preset_master();
			case 'web':
				return m.video_editor_export_preset_web();
			case 'social':
				return m.video_editor_export_preset_social();
			case 'draft':
				return m.video_editor_export_preset_draft();
		}
	}

	function setSubtitleMode(value: string): void {
		if (value === 'none' || value === 'burn' || value === 'sidecar' || value === 'embedded') {
			subtitleMode = value;
		}
	}

	function setCodec(value: string): void {
		const next = codecs.find((candidate) => candidate === value);
		if (next) {
			codecFallback = null;
			codec = next;
		}
	}

	export function openExportDialog(): void {
		if (!project || open) return;
		const snapshot = captureSnapshot();
		exportableSequences = createExportableSequences(
			$state.snapshot(project),
			snapshot,
			sequenceStore.activeSequenceId
		);
		selectedSequenceId = sequenceStore.activeSequenceId;
		if (resolutionProjectId !== project.id) {
			resolution = 'source';
			resolutionProjectId = project.id;
		}
		useRange = false;
		codecFallback = null;
		queueSubmissionError = null;
		open = true;
	}

	function selectSequence(value: string): void {
		selectedSequenceId = value === '__main__' ? null : value;
		resolution = 'source';
		useRange = false;
	}

	function queueSettings() {
		return {
			format,
			codec: videoFormat ? codec : undefined,
			quality,
			width: outputDimensions.width,
			height: outputDimensions.height,
			subtitleMode,
			jpegQuality:
				isSequenceFormat && (format === 'jpeg-sequence' || format === 'webp-sequence')
					? jpegQualityFor(quality)
					: undefined
		};
	}

	function submitQueueJobs(buildJobs: () => RenderQueueJob[]): void {
		queueSubmissionError = null;
		try {
			renderQueueStore.enqueue(buildJobs());
			open = false;
		} catch (cause) {
			queueSubmissionError = m.video_editor_queue_add_failed();
			onerror(cause instanceof Error ? cause : new Error(String(cause)));
		}
	}

	function enqueueCurrent(): void {
		if (!exportProject || !exportTimeline || !preflight.canExport) return;
		submitQueueJobs(() => [
			buildRenderQueueJob({
				project: exportProject,
				settings: queueSettings(),
				preflight,
				tracks: exportTimeline.tracks,
				items: exportTimeline.items,
				transitions: exportTimeline.transitions ?? [],
				compositions: exportTimeline.compositions ?? [],
				masterVolumeDb: exportTimeline.masterVolumeDb,
				masterMuted: exportTimeline.masterMuted,
				busAudioEq: exportTimeline.busAudioEq
			})
		]);
	}

	function enqueueSegments(
		ranges: readonly RenderQueueRange[],
		selected: ExportableSequence
	): void {
		const selectedProject = selected.project;
		const selectedTimeline = selectedProject.timeline;
		if (!selectedTimeline || ranges.length === 0) return;
		const settings = queueSettings();
		const segmentPreflights = ranges.map((range) =>
			assessExportPreflight({
				plan: instantSources
					? planInstantExport({
							project: selectedProject,
							media: mediaPool.mediaList,
							sources: instantSources,
							settings: {
								format,
								codec: videoFormat ? codec : undefined,
								width: settings.width,
								height: settings.height,
								range,
								subtitleMode
							}
						})
					: undefined,
				audioEncoderSupported: audioCodecNeeded ? audioEncoderSupport[audioCodecNeeded] : true,
				streamingOutputAvailable: Boolean(globalThis.navigator?.storage?.getDirectory),
				settings: { ...settings, range },
				fps: selectedProject.metadata.fps,
				projectWidth: selectedProject.metadata.width,
				projectHeight: selectedProject.metadata.height,
				items: selectedTimeline.items,
				tracks: selectedTimeline.tracks,
				transitions: selectedTimeline.transitions ?? [],
				codecSupported: videoFormat ? codecSupport[codec] : true,
				webpSupported,
				mediaStatuses,
				media: mediaPool.mediaList,
				hasRenderableBackground: selected.hasRenderableBackground,
				workerAvailable: typeof Worker !== 'undefined',
				offlineAudioContextAvailable: 'OfflineAudioContext' in globalThis,
				codecFallback: videoFormat ? (codecFallback ?? undefined) : undefined
			})
		);
		const blocked = segmentPreflights.find((result) => !result.canExport);
		if (blocked) {
			const check = blocked.checks.find((candidate) => candidate.severity === 'error');
			onerror(
				new Error((check && preflightMessage(check)) || m.video_editor_queue_segment_blocked())
			);
			return;
		}
		submitQueueJobs(() =>
			buildSegmentRenderQueueJobs({
				project: selectedProject,
				settings,
				preflight: segmentPreflights[0]!,
				tracks: selectedTimeline.tracks,
				items: selectedTimeline.items,
				transitions: selectedTimeline.transitions ?? [],
				compositions: selectedTimeline.compositions ?? [],
				masterVolumeDb: selectedTimeline.masterVolumeDb,
				masterMuted: selectedTimeline.masterMuted,
				busAudioEq: selectedTimeline.busAudioEq,
				ranges,
				name: (index) =>
					`${selectedProject.name} - ${m.video_editor_queue_part({ number: index + 1 })}`
			})
		);
	}

	function enqueueMarkerSegments(): void {
		if (!selectedSequence) return;
		const ranges = rangesFromMarkers(
			selectedSequence.project.timeline?.markers ?? [],
			preflight.range.startFrame,
			preflight.range.endFrame
		);
		if (ranges.length <= 1) {
			onerror(new Error(m.video_editor_queue_no_markers()));
			return;
		}
		enqueueSegments(ranges, selectedSequence);
	}

	function enqueueFixedSegments(seconds: number): void {
		if (!selectedSequence) return;
		enqueueSegments(
			rangesFromFixedDuration(
				preflight.range.startFrame,
				preflight.range.endFrame,
				Math.max(1, Math.round(seconds * selectedSequence.project.metadata.fps))
			),
			selectedSequence
		);
	}

	async function start(): Promise<void> {
		if (!exportProject || rendering || !preflight.canExport) return;
		rendering = true;
		const totalFrames = Math.max(0, preflight.range.endFrame - preflight.range.startFrame);
		progress = { phase: 'preparing', framesDone: 0, totalFrames, progress: 0 };
		startedAt = Date.now();
		const abortController = new AbortController();
		controller = abortController;
		const { width, height } = outputDimensions;
		try {
			const renderProject: Project = $state.snapshot(exportProject);
			const range = {
				startFrame: preflight.range.startFrame,
				endFrame: preflight.range.endFrame
			};
			if (isSequenceFormat) {
				const seqFormat =
					format === 'png-sequence' ? 'png' : format === 'webp-sequence' ? 'webp' : 'jpeg';
				let destination: 'zip' | FileSystemDirectoryHandle | undefined;
				if (sequenceDestination === 'directory') {
					if (getDirectoryPickerAvailable()) {
						try {
							destination = (await pickSequenceDirectory()) ?? 'zip';
						} catch (error) {
							if (error instanceof DOMException && error.name === 'AbortError') {
								rendering = false;
								progress = null;
								startedAt = undefined;
								controller = null;
								return;
							}
							destination = 'zip';
						}
					} else {
						destination = 'zip';
					}
				} else {
					destination = 'zip';
				}
				const { result } = await renderSequence({
					project: renderProject,
					options: {
						format: seqFormat,
						width,
						height,
						range,
						jpegQuality: jpegQualityFor(quality)
					},
					destination,
					signal: abortController.signal,
					onProgress: (value) => (progress = value)
				});
				const sequencePath = {
					renderPath: 'render',
					reencodedSeconds: totalFrames / exportProject.metadata.fps
				} as const;
				if (result.kind === 'workspace-directory') {
					ondone({
						...sequencePath,
						relPath: result.relPath,
						fileName: result.directoryName,
						blob: new Blob([], { type: 'application/octet-stream' })
					});
				} else if (result.kind === 'zip') {
					if (!result.savedToWorkspace) downloadBlob(result.blob, result.fileName);
					ondone({
						...sequencePath,
						relPath: result.relPath ?? `download:${result.fileName}`,
						fileName: result.fileName,
						blob: result.blob
					});
				} else {
					ondone({
						...sequencePath,
						relPath: `directory:${result.directoryName}`,
						fileName: result.directoryName,
						blob: new Blob([], { type: 'application/octet-stream' })
					});
				}
				open = false;
				return;
			}
			const result = isAudioExportFormat(format)
				? await renderAudio(renderProject, {
						format,
						range,
						plan: preflight.plan,
						signal: abortController.signal,
						onProgress: (value) => (progress = value)
					})
				: await renderVideo(renderProject, {
						format: isVideoExportFormat(format) ? format : 'webm',
						codec,
						quality,
						width,
						height,
						subtitleMode,
						range,
						plan: preflight.plan,
						signal: abortController.signal,
						onProgress: (value) => (progress = value)
					});
			ondone(result);
			open = false;
		} catch (cause) {
			if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
				onerror(cause instanceof Error ? cause : new Error(String(cause)));
			}
		} finally {
			rendering = false;
			progress = null;
			startedAt = undefined;
			controller = null;
		}
	}

	function cancelOrClose(): void {
		if (!rendering) {
			open = false;
			return;
		}
		controller?.abort();
	}

	onDestroy(() => {
		destroyed = true;
		codecProbeVersion += 1;
		controller?.abort();
	});
</script>

{#if project}
	<RenderQueuePanel projectId={project.id} compactTrigger={compactQueueTrigger} />
{/if}
<Button
	size="sm"
	variant={triggerVariant}
	class={triggerClass}
	{disabled}
	aria-label={triggerLabel ?? m.video_editor_export_render()}
	onclick={openExportDialog}
>
	{#if responsiveTrigger}
		<ThemeIcon role="download" />
		<span class="hidden sm:inline">{triggerLabel ?? m.video_editor_export_title()}</span>
	{:else if triggerLabel}
		{triggerLabel}
	{:else if compactTrigger}
		<span class="lg:hidden">{m.video_editor_export_title()}</span>
		<span class="hidden lg:inline">{m.video_editor_export_render()}</span>
	{:else}
		{m.video_editor_export_render()}
	{/if}
</Button>
<Dialog.Root bind:open>
	<Dialog.Content
		class="video-editor-theme !flex max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-xl border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-0 text-[var(--video-editor-text)] shadow-2xl sm:max-w-md"
		showCloseButton={!rendering}
		onInteractOutside={(event) => {
			if (rendering) event.preventDefault();
		}}
		onEscapeKeydown={(event) => {
			if (rendering) event.preventDefault();
		}}
	>
		<header class="shrink-0 border-b border-[var(--video-editor-border)] px-3 py-3 pe-12">
			<Dialog.Title id="export-title" class="text-base font-semibold"
				>{isAudioFormat ? m.common_export() : m.video_editor_export_title()}</Dialog.Title
			>
		</header>
		<div
			class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3"
			data-export-settings-scroll
		>
			{#if exportableSequences.length > 1 && selectedSequence}
				<div
					class="mt-4 rounded-lg border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] p-3"
				>
					<label class="text-xs text-muted-foreground">
						{m.video_editor_sequences()}
						<AppSelect
							class="mt-1 h-8 w-full text-sm"
							value={selectedSequenceId ?? '__main__'}
							options={exportableSequences.map((sequence) => ({
								value: sequence.id ?? '__main__',
								label: sequence.id === null ? m.video_editor_main_sequence() : sequence.name
							}))}
							disabled={rendering}
							onValueChange={selectSequence}
						/>
					</label>
					<div
						class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--video-editor-muted)] tabular-nums"
						aria-live="polite"
					>
						{#if !isAudioFormat}
							<span
								>{m.video_editor_export_resolution()}: {selectedSequence.project.metadata.width} × {selectedSequence
									.project.metadata.height}</span
							>
							<span>{selectedSequence.project.metadata.fps} fps</span>
						{/if}
						<span
							>{m.video_editor_project_duration({
								duration: formatMediaDuration(
									selectedSequence.durationInFrames / selectedSequence.project.metadata.fps
								)
							})}</span
						>
					</div>
				</div>
			{/if}
			{#if videoFormat}
				<div class="mt-4">
					<p class="text-xs text-muted-foreground">{m.video_editor_export_preset_label()}</p>
					<div
						class="mt-1 flex flex-wrap gap-2"
						role="group"
						aria-label={m.video_editor_export_preset_label()}
					>
						{#each EXPORT_PRESETS as preset (preset.id)}
							<Button
								size="sm"
								variant={activePreset === preset.id ? 'default' : 'outline'}
								disabled={rendering}
								onclick={() => applyPreset(preset.id)}
								aria-pressed={activePreset === preset.id}
							>
								{presetLabel(preset.id)}
							</Button>
						{/each}
					</div>
				</div>
			{/if}
			<div class="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
				<label class="text-xs text-muted-foreground">
					{m.video_editor_export_format()}<AppSelect
						class="mt-1 h-8 w-full text-sm"
						value={format}
						options={formatOptions}
						disabled={rendering}
						onValueChange={setFormat}
					/>
				</label>
				{#if videoFormat}
					<label class="text-xs text-muted-foreground"
						>{m.video_editor_export_codec()}<AppSelect
							class="mt-1 h-8 w-full text-sm"
							value={codec}
							disabled={rendering}
							options={codecs.map((candidate) => ({
								value: candidate,
								label: `${candidate.toUpperCase()}${codecSupport[candidate] === false ? ` ${m.video_editor_export_codec_unavailable()}` : ''}`,
								disabled: codecSupport[candidate] === false
							}))}
							onValueChange={setCodec}
						/>
					</label>
				{/if}
				{#if !isAudioFormat}
					<label class="text-xs text-muted-foreground">
						{#if isSequenceFormat && (format === 'jpeg-sequence' || format === 'webp-sequence')}
							{m.video_editor_export_jpeg_quality()}
						{:else}
							{m.video_editor_export_quality()}
						{/if}
						<AppSelect
							class="mt-1 h-8 w-full text-sm"
							value={quality}
							options={qualityOptions}
							disabled={rendering}
							onValueChange={setQuality}
						/>
					</label>
					<label class="text-xs text-muted-foreground">
						{m.video_editor_export_resolution()}<AppSelect
							class="mt-1 h-8 w-full text-sm"
							bind:value={resolution}
							options={resolutionOptions}
							disabled={rendering}
						/>
					</label>
				{/if}
				{#if !isSequenceFormat && !isAudioFormat}
					<label class="text-xs text-muted-foreground">
						{m.video_editor_export_subtitles()}<AppSelect
							class="mt-1 h-8 w-full text-sm"
							value={subtitleMode}
							options={subtitleOptions}
							disabled={rendering}
							onValueChange={setSubtitleMode}
						/>
					</label>
				{/if}
				{#if isSequenceFormat}
					<label class="text-xs text-muted-foreground">
						{m.video_editor_export_sequence_destination()}<AppSelect
							class="mt-1 h-8 w-full text-sm"
							value={sequenceDestination}
							options={sequenceDestinationOptions}
							disabled={rendering}
							onValueChange={(v) => {
								if (v === 'directory' || v === 'zip') sequenceDestination = v;
							}}
						/>
					</label>
				{/if}
			</div>
			{#if isSequenceFormat}
				<p class="mt-2 text-xs text-[var(--video-editor-muted)]" aria-live="polite">
					{m.video_editor_export_sequence_alpha_hint()}
				</p>
				<p class="mt-1 text-xs text-[var(--video-editor-muted)]">
					{m.video_editor_export_sequence_file_pattern({ pattern: sequenceFilePattern })}
				</p>
				{#if sequenceDestination === 'directory' && !getDirectoryPickerAvailable()}
					<p class="mt-1 text-xs text-warning-foreground">
						{m.video_editor_export_sequence_directory_unavailable()}
					</p>
				{/if}
				{#if sequenceDestination === 'zip'}
					<p class="mt-1 text-xs text-[var(--video-editor-muted)]">
						{m.video_editor_export_sequence_zip_hint()}
					</p>
				{:else}
					<p class="mt-1 text-xs text-[var(--video-editor-muted)]">
						{m.video_editor_export_sequence_directory_hint()}
					</p>
				{/if}
			{/if}
			<label class="mt-3 flex min-h-8 items-center gap-2 text-sm [@media(pointer:coarse)]:min-h-11">
				<Checkbox
					bind:checked={useRange}
					disabled={rendering ||
						exportTimeline?.inPoint === undefined ||
						exportTimeline.outPoint === undefined}
				/>{m.video_editor_export_range()}
			</label>
			{#if selectedRange && exportProject}
				{#key selectedSequenceId}
					<ExportChapters
						markers={exportTimeline?.markers ?? []}
						fps={exportProject.metadata.fps}
						range={selectedRange}
					/>
				{/key}
			{/if}
			{#if !rendering}
				<div
					class="mt-3 rounded-lg border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] p-3"
					aria-live="polite"
				>
					<div class="flex items-start gap-2">
						{#if preflight.pending}
							<ProtectedIcon
								icon="loading"
								class="mt-0.5 size-4 shrink-0 animate-spin text-[var(--video-editor-muted)] motion-reduce:animate-none"
							/>
						{:else if summarizePreflightSeverity(preflight.checks) === 'error'}
							<ProtectedIcon icon="error" class="mt-0.5 size-4 shrink-0 text-destructive" />
						{:else if summarizePreflightSeverity(preflight.checks) === 'warning'}
							<ProtectedIcon
								icon="warning"
								class="mt-0.5 size-4 shrink-0 text-warning-foreground"
							/>
						{:else}
							<ProtectedIcon icon="success" class="mt-0.5 size-4 shrink-0 text-success" />
						{/if}
						<div class="min-w-0 flex-1">
							<p class="text-xs font-medium">
								{preflight.pending
									? m.video_editor_preflight_checking()
									: preflight.canExport
										? m.video_editor_preflight_ready()
										: m.video_editor_preflight_blocked()}
							</p>
							<p class="mt-0.5 text-xs text-[var(--video-editor-muted)] tabular-nums">
								{m.video_editor_preflight_estimate({
									duration: preflight.estimatedDurationSeconds.toFixed(1),
									size: formatBytes(preflight.estimatedFileSizeBytes),
									path:
										preflight.exportPath === 'instant'
											? m.video_editor_preflight_path_instant()
											: preflight.exportPath === 'instant-video'
												? m.video_editor_preflight_path_instant_video()
												: preflight.predictedRenderPath === 'worker'
													? m.video_editor_preflight_path_worker()
													: m.video_editor_preflight_path_main_thread()
								})}
							</p>
						</div>
					</div>
					{#if visiblePreflightChecks.length > 0}
						<ul class="mt-2 space-y-1 border-t border-[var(--video-editor-border)] pt-2">
							{#each visiblePreflightChecks as check (check.id)}
								<li
									class={[
										'text-xs',
										check.severity === 'error'
											? 'text-destructive'
											: check.severity === 'warning'
												? 'text-warning-foreground'
												: 'text-[var(--video-editor-muted)]'
									]}
								>
									{preflightMessage(check)}
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			{/if}
		</div>
		<footer class="shrink-0 border-t border-[var(--video-editor-border)] p-3" data-export-actions>
			{#if queueSubmissionError}
				<p class="mb-3 text-xs text-destructive" role="alert">{queueSubmissionError}</p>
			{/if}
			{#if progress}
				<RenderProgress {progress} {startedAt} class="mb-3" />
			{/if}
			<div class="flex flex-col-reverse justify-end gap-2 sm:flex-row">
				{#if rendering}
					<Button variant="outline" class="w-full sm:w-auto" onclick={cancelOrClose}
						>{m.video_editor_export_cancel()}</Button
					>
				{:else}
					<Button class="w-full sm:w-auto" variant="ghost" onclick={cancelOrClose}
						>{m.video_editor_export_cancel()}</Button
					>
					<DropdownMenu.Root>
						<DropdownMenu.Trigger>
							{#snippet child({ props })}
								<Button
									{...props}
									class="w-full sm:w-auto"
									variant="outline"
									disabled={!canOpenQueueMenu}
								>
									<ThemeIcon role="add" />
									{m.video_editor_queue_add()}
									<ThemeIcon role="chevron-down" />
								</Button>
							{/snippet}
						</DropdownMenu.Trigger>
						<DropdownMenu.Content align="end" class="video-editor-theme min-w-52">
							<DropdownMenu.Item disabled={!preflight.canExport} onclick={enqueueCurrent}>
								{m.video_editor_queue_add_current()}
							</DropdownMenu.Item>
							<DropdownMenu.Separator />
							<DropdownMenu.Label>{m.video_editor_queue_segments()}</DropdownMenu.Label>
							<DropdownMenu.Item onclick={enqueueMarkerSegments}>
								{m.video_editor_queue_per_marker()}
							</DropdownMenu.Item>
							{#each [10, 30, 60] as seconds (seconds)}
								<DropdownMenu.Item onclick={() => enqueueFixedSegments(seconds)}>
									{m.video_editor_queue_fixed_seconds({ seconds })}
								</DropdownMenu.Item>
							{/each}
						</DropdownMenu.Content>
					</DropdownMenu.Root>
					<Button class="w-full sm:w-auto" disabled={!preflight.canExport} onclick={start}
						>{m.video_editor_export_start_now()}</Button
					>
				{/if}
			</div>
		</footer>
	</Dialog.Content>
</Dialog.Root>
