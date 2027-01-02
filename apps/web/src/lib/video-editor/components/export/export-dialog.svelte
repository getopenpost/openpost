<!--
	Export dialog: the outcome banner and any problems, what to export (type,
	range, file name), how (presets, format), and the two destinations. Export queues a frozen snapshot and closes; progress
	continues in the header.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { VideoCodec } from 'mediabunny';
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Input } from '@openpost/ui/components/input';
	import AppSelect from '#lib/components/app-select.svelte';
	import { Disclosure, SelectRow, SegmentedRow } from '#lib/components/editor-density/index.ts';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { toUserMessage } from '#lib/errors.ts';
	import type { Project } from '#lib/video-editor/project/types.ts';
	import { supportedExportVideoCodecs } from '#lib/video-editor/media/render-export.ts';
	import {
		releaseWarmExportResources,
		scheduleWarmExportRelease,
		warmExportPipeline
	} from '#lib/video-editor/media/export-warmup.ts';
	import { renderVideoBitrate } from '../../export/render-bitrate';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { assessExportPreflight } from '#lib/video-editor/media/export-preflight.ts';
	import {
		canEncodeWebP,
		getDirectoryPickerAvailable,
		pickSequenceDirectory
	} from '#lib/video-editor/media/image-sequence-export.ts';
	import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { setCurrentFrame } from '#lib/video-editor/timeline/actions/items.ts';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
	import { planInstantExport } from '../../export/instant-plan';
	import { probeInstantSources, type ProbedSourceInfo } from '../../export/instant-sources';
	import { diagnoseSplices } from '../../export/splice-reasons';
	import {
		audioCodecToEncode,
		probeAudioEncoder,
		probeVideoEncoder,
		referencedMedia
	} from '../../export/export-plan';
	import { isVideoContainer } from '../../export/container-formats';
	import { sourceOutcome } from '../../export/source-export';
	import {
		estimateExportSeconds,
		exportFixesReachInstant,
		exportReasonsWithSplices,
		type ExportReason
	} from '../../export/export-fixes';
	import { exportSpeedFactor } from '../../export/export-speed';
	import {
		estimateRemainingExportSeconds,
		inspectRenderAheadReadiness,
		type RenderAheadReadiness
	} from '../../export/render-ahead/cached-export';
	import { renderAheadController } from '../../export/render-ahead/controller.svelte';
	import { renderAheadTargetKey } from '../../export/render-ahead/handoff-types';
	import { recordLastExportSettings } from '../../export/render-ahead/last-export-settings';
	import {
		exportOutcomes,
		exportResolutions,
		matchOutcome,
		outcomeSettings,
		resolutionLabel,
		type ExportOutcomeContext,
		type ExportOutcomeId,
		type ExportPresetSelection
	} from '../../export/export-presets';
	import {
		buildRenderQueueJob,
		buildSegmentRenderQueueJobs,
		rangesFromFixedDuration,
		rangesFromMarkers,
		type RenderQueueRange
	} from '../../export/render-queue-job';
	import { renderQueueStore, type RenderQueueJob } from '../../export/render-queue-store';
	import { sequenceDirectoryHandles } from '../../export/render-queue-runner';
	import { captureSnapshot } from '../../timeline/commands/snapshot.svelte';
	import { sequenceStore } from '../../sequences/sequence-store.svelte';
	import {
		createExportableSequences,
		type ExportableSequence
	} from '../../export/exportable-sequences';
	import ExportChapters from '../export-chapters.svelte';
	import ExportPathBanner from './export-path-banner.svelte';
	import ExportRangeCard, { type ExportRangeMode } from './export-range-card.svelte';
	import ExportPreflightList from './export-preflight-list.svelte';
	import { codecLabel, reasonFix, type ReasonContext } from './export-reasons';

	type ExportKind = 'video' | 'audio' | 'frames';
	type AudioFormat = 'mp3' | 'aac' | 'wav';
	type FramesFormat = 'png-sequence' | 'jpeg-sequence' | 'webp-sequence';
	type Quality = 'draft' | 'standard' | 'high';
	type SubtitleMode = 'none' | 'burn' | 'sidecar' | 'embedded';

	let {
		project,
		probeCodec = probeVideoEncoder
	}: {
		project: Project | null;
		probeCodec?: (codec: VideoCodec, size: { width: number; height: number }) => Promise<boolean>;
	} = $props();

	const shell = getEditorShell();

	let open = $state(false);
	let intent = $state<'download' | 'post'>('download');
	let exportableSequences = $state.raw<ExportableSequence[]>([]);
	let selectedSequenceId = $state<string | null>(null);
	let kind = $state<ExportKind>('video');
	let audioFormat = $state<AudioFormat>('aac');
	let framesFormat = $state<FramesFormat>('png-sequence');
	/** Settings the person chose; until then they follow the default outcome. */
	let manual = $state<ExportPresetSelection | null>(null);
	let preferredOutcome = $state<ExportOutcomeId | null>(null);
	let rangeMode = $state<ExportRangeMode>('all');
	let fileName = $state('');
	let subtitleMode = $state<SubtitleMode>('burn');
	let sequenceDestination = $state<'zip' | 'directory'>('zip');
	let formatOpen = $state(false);
	let codecSupport = $state.raw<Partial<Record<VideoCodec, boolean>>>({});
	let audioEncoderSupport = $state.raw<Record<string, boolean>>({});
	let webpSupported = $state<boolean | undefined>(undefined);
	let instantSources = $state.raw<ReadonlyMap<string, ProbedSourceInfo> | null>(null);
	let readiness = $state.raw<RenderAheadReadiness | null>(null);
	let busyFix = $state<number | null>(null);
	let submitError = $state('');
	let destroyed = false;
	let codecProbeVersion = 0;

	const selectedSequence = $derived(
		exportableSequences.find(({ id }) => id === selectedSequenceId) ?? exportableSequences[0]
	);
	const isActiveSequence = $derived(
		(selectedSequence?.id ?? null) === sequenceStore.activeSequenceId
	);
	const exportProject = $derived(selectedSequence?.project ?? project);
	const timeline = $derived(exportProject?.timeline);
	const fps = $derived(exportProject?.metadata.fps ?? 30);
	const canvas = $derived({
		width: exportProject?.metadata.width ?? 1920,
		height: exportProject?.metadata.height ?? 1080
	});
	const inOut = $derived.by(() => {
		if (timeline?.inPoint === undefined && timeline?.outPoint === undefined) return null;
		// One mark is enough: the other side is then the start or the end of the video.
		const startFrame = timeline.inPoint ?? 0;
		const duration = selectedSequence?.durationInFrames ?? 0;
		const endFrame = Math.min(timeline.outPoint ?? duration, duration);
		return endFrame > startFrame ? { startFrame, endFrame } : null;
	});
	const selectedItems = $derived(
		isActiveSequence
			? (timeline?.items ?? []).filter((item) => editorSelection.ids.includes(item.id))
			: []
	);
	const range = $derived.by(() => {
		if (rangeMode === 'inout' && inOut) return inOut;
		if (rangeMode === 'selection' && selectedItems.length > 0)
			return {
				startFrame: Math.min(...selectedItems.map((item) => item.from)),
				endFrame: Math.max(...selectedItems.map((item) => item.from + item.durationInFrames))
			};
		return { startFrame: 0, endFrame: selectedSequence?.durationInFrames ?? 0 };
	});
	const output = $derived.by(() => {
		if (resolution === 'source' || kind === 'audio') return canvas;
		const [width, height] = resolution.split('x').map(Number);
		return { width: width || canvas.width, height: height || canvas.height };
	});
	const hasCaptions = $derived(
		(timeline?.items ?? []).some(
			(item) =>
				item.type === 'subtitle' &&
				!item.disabled &&
				item.from < range.endFrame &&
				item.from + item.durationInFrames > range.startFrame
		)
	);
	const effectiveSubtitles = $derived<SubtitleMode>(hasCaptions ? subtitleMode : 'none');
	const hasChapters = $derived(
		(timeline?.markers ?? []).some((marker) => !marker.kind && marker.label?.trim())
	);

	// Instant export: probe the referenced sources once per open dialog.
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

	/** Container and codec of the sources when copying them would work. */
	const sourceOutcomeValue = $derived(
		exportProject && instantSources
			? sourceOutcome({
					project: exportProject,
					media: mediaPool.mediaList,
					sources: instantSources,
					range,
					hasCaptions
				})
			: undefined
	);
	const outcomeContext = $derived<ExportOutcomeContext>({
		width: canvas.width,
		height: canvas.height,
		source: sourceOutcomeValue
	});
	const outcomes = $derived(exportOutcomes(outcomeContext));
	// Until the person chooses, settings follow the sources: instant when it can be.
	const videoSettings = $derived(
		manual ?? outcomeSettings(sourceOutcomeValue ? 'source' : 'recommended', outcomeContext)
	);
	const videoFormat = $derived(videoSettings.format);
	const codec = $derived(videoSettings.codec);
	const quality = $derived<Quality>(videoSettings.quality);
	const resolution = $derived(videoSettings.resolution);
	const format = $derived(
		kind === 'video' ? videoFormat : kind === 'audio' ? audioFormat : framesFormat
	);
	const activeOutcome = $derived(
		kind === 'video'
			? matchOutcome(
					{ format: videoFormat, codec, quality, resolution },
					outcomeContext,
					preferredOutcome
				)
			: null
	);
	const codecs = $derived(kind === 'video' ? supportedExportVideoCodecs(videoFormat) : []);
	$effect(() => {
		if (kind !== 'video' || !open) return;
		const requestFormat = videoFormat;
		const activeCodec = codec;
		const size = output;
		// Only probe the active codec until the user expands the Format disclosure.
		const candidates = formatOpen ? supportedExportVideoCodecs(requestFormat) : [activeCodec];
		const version = ++codecProbeVersion;
		void Promise.all(
			candidates.map(async (candidate) => [candidate, await probeCodec(candidate, size)] as const)
		).then((results) => {
			if (destroyed || version !== codecProbeVersion) return;
			codecSupport = formatOpen
				? Object.fromEntries(results)
				: { ...codecSupport, ...Object.fromEntries(results) };
		});
	});
	$effect(() => {
		if (framesFormat === 'webp-sequence' && kind === 'frames' && webpSupported === undefined)
			void canEncodeWebP().then((supported) => {
				if (!destroyed) webpSupported = supported;
			});
	});

	const plan = $derived.by(() => {
		if (!exportProject || !instantSources || kind === 'frames') return undefined;
		return planInstantExport({
			project: exportProject,
			media: mediaPool.mediaList,
			sources: instantSources,
			settings: {
				format,
				codec: kind === 'video' ? codec : undefined,
				width: output.width,
				height: output.height,
				range,
				subtitleMode: effectiveSubtitles
			}
		});
	});
	// Pre-warm export workers, encoder probes, and WASM kernels while the dialog is open for
	// rendered video exports so short timelines do not spend a second starting up on submit.
	$effect(() => {
		if (!open) {
			scheduleWarmExportRelease();
			return;
		}
		if (kind !== 'video' || !exportProject) return;
		const needsRender =
			plan !== undefined
				? plan.kind === 'render'
				: planInstantExport({
						project: exportProject,
						media: mediaPool.mediaList,
						sources: new Map(),
						settings: {
							format: videoFormat,
							codec,
							width: output.width,
							height: output.height,
							range,
							subtitleMode: effectiveSubtitles
						}
					}).blockers.some((blocker) => blocker.code !== 'source-unread');
		if (!needsRender) return;
		const items = timeline?.items ?? [];
		const media = mediaPool.mediaList;
		const videos = media.filter((entry) => entry.mimeType.startsWith('video/'));
		const bitrate = renderVideoBitrate({
			quality,
			width: output.width,
			height: output.height,
			startFrame: range.startFrame,
			endFrame: range.endFrame,
			items,
			media
		});
		const controller = new AbortController();
		void warmExportPipeline({
			format: videoFormat,
			codec,
			width: output.width,
			height: output.height,
			bitrate,
			fps,
			sourcePixels: Math.max(0, ...videos.map((entry) => entry.width * entry.height)),
			signal: controller.signal
		});
		return () => controller.abort();
	});
	const audioCodecNeeded = $derived(kind === 'frames' ? null : audioCodecToEncode(format, plan));
	$effect(() => {
		if (!open) return;
		const needed = audioCodecNeeded;
		const candidates: Array<'mp3' | 'aac' | 'opus'> = [];
		if (needed === 'mp3' || needed === 'aac' || needed === 'opus') {
			candidates.push(needed);
		}
		if (kind === 'audio' && !candidates.includes('mp3')) {
			candidates.push('mp3');
		}
		for (const candidate of candidates) {
			if (audioEncoderSupport[candidate] !== undefined) continue;
			void probeAudioEncoder(candidate).then((supported) => {
				if (!destroyed) audioEncoderSupport = { ...audioEncoderSupport, [candidate]: supported };
			});
		}
	});
	const jpegQuality = $derived(quality === 'draft' ? 0.7 : quality === 'high' ? 0.98 : 0.92);
	const preflight = $derived(
		assessExportPreflight({
			settings: {
				format,
				codec: kind === 'video' ? codec : undefined,
				quality,
				width: output.width,
				height: output.height,
				subtitleMode: effectiveSubtitles,
				range,
				jpegQuality: kind === 'frames' && framesFormat !== 'png-sequence' ? jpegQuality : undefined
			},
			fps,
			projectWidth: canvas.width,
			projectHeight: canvas.height,
			items: timeline?.items ?? [],
			tracks: timeline?.tracks ?? [],
			transitions: timeline?.transitions ?? [],
			codecSupported: kind === 'video' ? codecSupport[codec] : true,
			audioEncoderSupported: audioCodecNeeded ? audioEncoderSupport[audioCodecNeeded] : true,
			webpSupported,
			mediaStatuses: Object.fromEntries(
				mediaPool.order.map((id) => [id, mediaPool.entry(id)?.status])
			),
			media: mediaPool.mediaList,
			hasRenderableBackground: selectedSequence?.hasRenderableBackground,
			workerAvailable: typeof Worker !== 'undefined',
			plan,
			streamingOutputAvailable: Boolean(globalThis.navigator?.storage?.getDirectory)
		})
	);
	const spliceDiagnosis = $derived.by(() => {
		if (!exportProject || !instantSources || kind !== 'video' || plan?.kind !== 'render')
			return undefined;
		return diagnoseSplices({
			project: exportProject,
			media: mediaPool.mediaList,
			sources: instantSources,
			settings: {
				format: videoFormat,
				codec,
				quality,
				width: output.width,
				height: output.height,
				burnSubtitles: effectiveSubtitles === 'burn',
				startFrame: plan.startFrame,
				totalFrames: Math.max(0, plan.endFrame - plan.startFrame)
			}
		});
	});
	const reasons = $derived(plan ? exportReasonsWithSplices(plan, spliceDiagnosis) : []);
	const fixesReachInstant = $derived(plan ? exportFixesReachInstant(plan) : false);
	// Opening the Export dialog boosts remaining pieces at full power with the shown settings.
	$effect(() => {
		if (!open || kind !== 'video' || !exportProject || !preflight.canExport) return;
		if (plan?.kind === 'instant' || range.endFrame <= range.startFrame) return;
		return renderAheadController.boostDialog({
			project: exportProject,
			media: mediaPool.mediaList,
			workspaceId: shell.env.cloudStorage ? shell.env.workspaceId : undefined,
			format: videoFormat,
			codec,
			quality,
			width: output.width,
			height: output.height,
			range,
			subtitleMode: effectiveSubtitles
		});
	});

	// First-look readiness check when the dialog opens or settings change (live piece updates
	// flow directly from `renderAheadController.progress` without re-planning or re-hashing).
	$effect(() => {
		if (!open || kind !== 'video' || !exportProject || range.endFrame <= range.startFrame) {
			readiness = null;
			return;
		}
		const currentPlan = plan;
		const controller = new AbortController();
		void inspectRenderAheadReadiness({
			project: exportProject,
			media: mediaPool.mediaList,
			format: videoFormat,
			codec,
			quality,
			width: output.width,
			height: output.height,
			range,
			subtitleMode: effectiveSubtitles,
			estimatedBytes: preflight.estimatedFileSizeBytes,
			plan: currentPlan,
			workspaceId: shell.env.cloudStorage ? shell.env.workspaceId : undefined,
			signal: controller.signal
		}).then(
			(value) => {
				if (!controller.signal.aborted && !destroyed) readiness = value;
			},
			() => {
				if (!controller.signal.aborted && !destroyed) readiness = null;
			}
		);
		return () => controller.abort();
	});

	const dialogTargetKey = $derived(
		exportProject
			? renderAheadTargetKey({
					projectId: exportProject.id,
					workspaceId: shell.env.cloudStorage ? shell.env.workspaceId : undefined,
					format: videoFormat,
					codec,
					quality,
					width: output.width,
					height: output.height,
					range,
					subtitleMode: effectiveSubtitles
				})
			: null
	);
	const livePassProgress = $derived(
		dialogTargetKey && renderAheadController.progress?.targetKey === dialogTargetKey
			? renderAheadController.progress
			: null
	);

	// The model, scaled by how fast exports of this kind really ran on this device,
	// counting only the work not yet ready in browser storage.
	const estimateSeconds = $derived.by(() => {
		const durationSeconds = preflight.range.frameCount / Math.max(1, fps);
		if (kind === 'video' && plan?.kind === 'render' && livePassProgress !== null) {
			return estimateRemainingExportSeconds({
				estimatedBytes: preflight.estimatedFileSizeBytes,
				durationSeconds,
				totalFrames: livePassProgress.totalFrames,
				missingFrames: Math.max(0, livePassProgress.totalFrames - livePassProgress.readyFrames),
				audioReady: livePassProgress.audioReady,
				width: output.width,
				height: output.height,
				fps
			});
		}
		if (kind === 'video' && readiness !== null) {
			return readiness.estimatedRemainingSeconds;
		}
		return (
			exportSpeedFactor(plan?.kind ?? 'render') *
			estimateExportSeconds({
				kind: plan?.kind ?? 'render',
				estimatedBytes: preflight.estimatedFileSizeBytes,
				durationSeconds,
				width: output.width,
				height: output.height,
				fps,
				keptShare: spliceDiagnosis?.keptShare
			})
		);
	});
	const reasonContext = $derived<ReasonContext>({
		fps,
		item: (id) => timeline?.items.find((item) => item.id === id),
		width: output.width,
		height: output.height,
		format
	});
	const canPost = $derived(Boolean(shell.env.workspaceId) && kind !== 'frames');
	const outputExtension = $derived(
		kind === 'frames' ? 'zip' : kind === 'audio' ? audioFormat : videoFormat
	);

	function outcomeLabel(id: ExportOutcomeId): string {
		switch (id) {
			case 'source':
				return m.video_editor_export_outcome_source();
			case 'best':
				return m.video_editor_export_outcome_best();
			case 'recommended':
				return m.common_recommended();
			case 'small':
				return m.video_editor_export_outcome_small();
			case 'vertical':
				return m.video_editor_export_outcome_vertical();
		}
	}

	function outcomeHint(id: ExportOutcomeId): string {
		switch (id) {
			case 'source':
				return m.video_editor_export_outcome_source_hint();
			case 'best':
				return m.video_editor_export_outcome_best_hint();
			case 'recommended':
				return m.video_editor_export_outcome_recommended_hint();
			case 'small':
				return m.video_editor_export_outcome_small_hint();
			case 'vertical':
				return m.video_editor_export_outcome_vertical_hint();
		}
	}

	function update(patch: Partial<ExportPresetSelection>): void {
		preferredOutcome = null;
		manual = { ...videoSettings, ...patch };
	}

	function chooseOutcome(id: ExportOutcomeId): void {
		preferredOutcome = id;
		manual = outcomeSettings(id, outcomeContext);
	}

	function setVideoFormat(value: string): void {
		if (!isVideoContainer(value)) return;
		const available = supportedExportVideoCodecs(value);
		update({
			format: value,
			codec: available.includes(codec) ? codec : value === 'webm' ? 'vp9' : 'avc'
		});
	}

	function setCodec(value: string): void {
		const next = codecs.find((candidate) => candidate === value);
		if (next) update({ codec: next });
	}

	function setQuality(value: string): void {
		if (value === 'draft' || value === 'standard' || value === 'high') update({ quality: value });
	}

	function setResolution(value: string): void {
		update({ resolution: value });
	}

	function setKind(value: ExportKind): void {
		kind = value;
		submitError = '';
	}

	// The sequence size comes first; a preset of the same size would only repeat it.
	const resolutionOptions = $derived.by(() => {
		const sizes = exportResolutions(canvas.width, canvas.height);
		if (resolution !== 'source' && !sizes.includes(resolution)) sizes.push(resolution);
		return [
			{ value: 'source', label: resolutionLabel(`${canvas.width}x${canvas.height}`) },
			...sizes.map((value) => ({ value, label: resolutionLabel(value) }))
		];
	});

	function sequenceProjects(): ExportableSequence[] {
		if (!project) return [];
		return createExportableSequences(
			$state.snapshot(project),
			captureSnapshot(),
			sequenceStore.activeSequenceId
		);
	}

	export function openExportDialog(nextIntent: 'download' | 'post' = 'download'): void {
		if (!project) return;
		intent = nextIntent;
		exportableSequences = sequenceProjects();
		selectedSequenceId = sequenceStore.activeSequenceId;
		const sequence = exportableSequences.find(({ id }) => id === selectedSequenceId);
		fileName = sequence?.name ?? project.name;
		rangeMode = inOut ? 'inout' : 'all';
		submitError = '';
		busyFix = null;
		preferredOutcome = null;
		if (nextIntent === 'post' && kind === 'frames') kind = 'video';
		open = true;
	}

	export function closeExportDialog(): void {
		open = false;
	}

	function selectSequence(value: string): void {
		selectedSequenceId = value === '__main__' ? null : value;
		fileName = selectedSequence?.name ?? fileName;
		rangeMode = inOut ? 'inout' : 'all';
		instantSources = null;
		preferredOutcome = null;
	}

	/** Timeline fixes change the project: refresh the frozen copy the dialog plans from. */
	function refresh(): void {
		const id = selectedSequenceId;
		exportableSequences = sequenceProjects();
		selectedSequenceId = id;
	}

	async function applyFix(reason: ExportReason, index: number): Promise<void> {
		const fix = reasonFix(reason, reasonContext);
		if (!fix || busyFix !== null) return;
		if (reason.kind === 'cuts') {
			if (!isActiveSequence) return;
			busyFix = index;
			try {
				await editorCommands.invoke('cuts.snapToKeyframes', { cuts: reason.cuts });
				refresh();
			} finally {
				busyFix = null;
			}
			return;
		}
		if (reason.kind === 'splice') {
			const detail = reason.refusal.fix;
			switch (detail?.kind) {
				case 'use-standard-quality':
					setQuality('standard');
					return;
				case 'use-high-quality':
					setQuality('high');
					return;
				case 'use-source-size':
					setResolution('source');
					return;
				case 'use-source-codec':
					setCodec(detail.codec);
					return;
				case 'use-container':
					setVideoFormat(detail.format);
					return;
				case 'show-on-timeline': {
					if (!isActiveSequence) return;
					editorSelection.selectItems(detail.itemIds);
					if (reason.refusal.frame !== undefined) setCurrentFrame(reason.refusal.frame);
					open = false;
					return;
				}
			}
			return;
		}
		const blocker = reason.blocker;
		const detail = blocker.fix;
		switch (detail?.kind) {
			case 'close-gap':
				busyFix = index;
				try {
					await editorCommands.invoke('gap.close', { frame: detail.frame });
					refresh();
				} finally {
					busyFix = null;
				}
				return;
			case 'use-source-size':
				setResolution('source');
				return;
			case 'use-source-codec':
				setCodec(detail.codec);
				return;
			case 'use-container':
				setVideoFormat(detail.format);
				return;
			case 'use-sidecar-captions':
				subtitleMode = 'sidecar';
				return;
			case 'show-on-timeline': {
				if (!isActiveSequence) return;
				editorSelection.selectItems(detail.itemIds);
				if (blocker.frame !== undefined) setCurrentFrame(blocker.frame);
				open = false;
				return;
			}
		}
	}

	async function trimAudioTail(): Promise<void> {
		if (busyFix !== null) return;
		busyFix = -1;
		try {
			await editorCommands.invoke('audio.trimToPicture');
			refresh();
		} finally {
			busyFix = null;
		}
	}

	function safeFileName(): string {
		const trimmed = fileName.trim().replace(/\.[a-z0-9]{2,4}$/iu, '');
		return trimmed || selectedSequence?.name || project?.name || m.common_export();
	}

	function queueSettings() {
		return {
			format,
			codec: kind === 'video' ? codec : undefined,
			quality,
			width: output.width,
			height: output.height,
			subtitleMode: effectiveSubtitles,
			jpegQuality: kind === 'frames' && framesFormat !== 'png-sequence' ? jpegQuality : undefined
		};
	}

	function jobOptions(target: Project) {
		const snapshotTimeline = target.timeline;
		return {
			project: { ...target, name: safeFileName() },
			settings: queueSettings(),
			preflight,
			tracks: snapshotTimeline?.tracks ?? [],
			items: snapshotTimeline?.items ?? [],
			transitions: snapshotTimeline?.transitions ?? [],
			compositions: snapshotTimeline?.compositions ?? [],
			masterVolumeDb: snapshotTimeline?.masterVolumeDb,
			masterMuted: snapshotTimeline?.masterMuted,
			busAudioEq: snapshotTimeline?.busAudioEq
		};
	}

	function withDestination(jobs: RenderQueueJob[], destination: 'project' | 'post') {
		return jobs.map((job) => ({
			...job,
			destination,
			workspaceId: destination === 'post' ? shell.env.workspaceId : undefined
		}));
	}

	async function submit(destination: 'project' | 'post'): Promise<void> {
		if (!exportProject || !preflight.canExport) return;
		submitError = '';
		let directory: FileSystemDirectoryHandle | null = null;
		if (kind === 'frames' && sequenceDestination === 'directory') {
			try {
				directory = await pickSequenceDirectory();
			} catch (error) {
				if (error instanceof DOMException && error.name === 'AbortError') return;
			}
			if (!directory) return;
		}
		try {
			if (kind === 'video') {
				recordLastExportSettings(exportProject.id, {
					format: videoFormat,
					codec,
					quality,
					width: output.width,
					height: output.height,
					canvasWidth: canvas.width,
					canvasHeight: canvas.height,
					subtitleMode: effectiveSubtitles
				});
				// Keep in-flight dialog boost workers alive across dialog close so export claims them.
				renderAheadController.prepareHandoffToExport();
			}
			const jobs = withDestination([buildRenderQueueJob(jobOptions(exportProject))], destination);
			if (directory) sequenceDirectoryHandles.set(jobs[0]!.id, directory);
			renderQueueStore.enqueue(jobs);
			open = false;
		} catch (error) {
			submitError = toUserMessage(error, m.video_editor_queue_add_failed());
		}
	}

	function submitSegments(ranges: readonly RenderQueueRange[]): void {
		if (!exportProject || !preflight.canExport) return;
		if (ranges.length <= 1) {
			submitError = m.video_editor_queue_no_markers();
			return;
		}
		try {
			const base = safeFileName();
			const jobs = buildSegmentRenderQueueJobs({
				...jobOptions(exportProject),
				ranges,
				name: (index) => `${base} - ${m.video_editor_queue_part({ number: index + 1 })}`
			});
			renderQueueStore.enqueue(withDestination(jobs, 'project'));
			open = false;
		} catch (error) {
			submitError = toUserMessage(error, m.video_editor_queue_add_failed());
		}
	}

	onDestroy(() => {
		destroyed = true;
		codecProbeVersion += 1;
		releaseWarmExportResources();
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="video-editor-theme editor-density !flex max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-xl border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-0 text-[var(--video-editor-text)] shadow-2xl sm:max-w-[720px]"
		data-density="editor"
		data-export-dialog
	>
		<header class="flex shrink-0 items-center gap-3 px-4 pe-12 pt-4 pb-3">
			<Dialog.Title class="text-base font-semibold">{m.common_export()}</Dialog.Title>
			{#if exportableSequences.length > 1}
				<AppSelect
					size="xs"
					class="w-auto max-w-56"
					value={selectedSequenceId ?? '__main__'}
					ariaLabel={m.video_editor_sequences()}
					options={exportableSequences.map((sequence) => ({
						value: sequence.id ?? '__main__',
						label: sequence.id === null ? m.video_editor_main_sequence() : sequence.name
					}))}
					onValueChange={selectSequence}
				/>
			{/if}
		</header>
		<div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
			{#if kind !== 'frames'}
				<ExportPathBanner
					{plan}
					pending={preflight.pending && !plan}
					seconds={estimateSeconds}
					{reasons}
					context={reasonContext}
					{busyFix}
					{fixesReachInstant}
					onfix={(reason, index) => void applyFix(reason, index)}
				/>
			{/if}
			<ExportPreflightList
				checks={preflight.checks}
				{codec}
				audioCodec={audioCodecNeeded}
				{format}
				{fps}
				fixing={busyFix !== null}
				ontrimaudio={isActiveSequence ? () => void trimAudioTail() : undefined}
			/>
			<div class="mt-4 grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
				<div class="min-w-0 space-y-4">
					<section class="space-y-2" aria-labelledby="export-kind-label">
						<h3 id="export-kind-label" class="text-xs font-medium text-[var(--video-editor-text)]">
							{m.video_editor_export_type()}
						</h3>
						<SegmentedControl
							label={m.video_editor_export_type()}
							value={kind}
							options={[
								{ value: 'video', label: m.common_video() },
								{ value: 'audio', label: m.common_audio() },
								{ value: 'frames', label: m.video_editor_export_type_frames() }
							]}
							onchange={setKind}
						/>
					</section>
					<ExportRangeCard
						mode={rangeMode}
						hasInOut={inOut !== null}
						hasSelection={selectedItems.length > 0}
						{range}
						{fps}
						onchange={(mode) => (rangeMode = mode)}
					/>
					<label class="block">
						<span class="text-xs font-medium text-[var(--video-editor-text)]">
							{m.video_editor_export_file_name()}
						</span>
						<span class="mt-2 flex items-center gap-1.5">
							<Input
								size="sm"
								class="min-w-0 flex-1"
								bind:value={fileName}
								maxlength={120}
								data-export-file-name
							/>
							<span
								class="shrink-0 font-mono text-xs text-[var(--video-editor-muted)] tabular-nums"
							>
								.{outputExtension}
							</span>
						</span>
					</label>
				</div>
				<div class="min-w-0 space-y-4">
					{#if kind === 'video'}
						<section aria-labelledby="export-outcome-label">
							<h3
								id="export-outcome-label"
								class="text-xs font-medium text-[var(--video-editor-text)]"
							>
								{m.video_editor_audio_eq_preset()}
							</h3>
							<div
								class="mt-2 grid grid-cols-1 gap-2 min-[22.5rem]:grid-cols-2"
								role="radiogroup"
								aria-labelledby="export-outcome-label"
							>
								{#each outcomes as outcome (outcome)}
									<button
										type="button"
										role="radio"
										aria-checked={activeOutcome === outcome}
										data-export-outcome={outcome}
										class={[
											'flex min-h-9 items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-start text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--video-editor-focus)] motion-reduce:transition-none',
											outcome === 'source' && 'min-[22.5rem]:col-span-2',
											activeOutcome === outcome
												? 'border-[var(--video-editor-focus-border)] bg-[var(--video-editor-accent-faint)] text-[var(--video-editor-text)]'
												: 'border-[var(--video-editor-border)] text-[var(--video-editor-text)] hover:bg-[var(--video-editor-control-hover)]'
										]}
										onclick={() => chooseOutcome(outcome)}
									>
										<span class="min-w-0 flex-1">
											<span class="block truncate">{outcomeLabel(outcome)}</span>
											<span
												class="block text-xs font-normal text-pretty text-[var(--video-editor-muted)]"
											>
												{outcomeHint(outcome)}
											</span>
										</span>
										{#if activeOutcome === outcome}
											<ThemeIcon
												role="check"
												class="size-3.5 shrink-0 text-[var(--video-editor-focus)]"
											/>
										{/if}
									</button>
								{/each}
							</div>
						</section>
						<Disclosure
							label={m.video_editor_export_change_format()}
							summary={`${videoFormat.toUpperCase()} · ${Math.min(output.width, output.height)}p`}
							bind:open={formatOpen}
						>
							<div class="space-y-1 pt-1">
								<SelectRow
									label={m.video_editor_export_container()}
									value={videoFormat}
									options={[
										{ value: 'mp4', label: 'MP4' },
										{ value: 'mov', label: 'MOV' },
										{ value: 'webm', label: 'WebM' },
										{ value: 'mkv', label: 'MKV' }
									]}
									onchange={setVideoFormat}
								/>
								<SelectRow
									label={m.video_editor_export_codec()}
									value={codec}
									options={codecs.map((candidate) => ({
										value: candidate,
										label:
											codecSupport[candidate] === false
												? `${codecLabel(candidate)} ${m.video_editor_export_codec_unavailable()}`
												: codecLabel(candidate),
										disabled: codecSupport[candidate] === false
									}))}
									onchange={setCodec}
								/>
								<SegmentedRow
									label={m.common_quality()}
									value={quality}
									options={[
										{ value: 'draft', label: m.video_editor_export_quality_draft() },
										{ value: 'standard', label: m.video_editor_local_music_standard() },
										{ value: 'high', label: m.common_high() }
									]}
									onchange={setQuality}
								/>
								<SelectRow
									label={m.video_editor_export_resolution()}
									value={resolution}
									options={resolutionOptions}
									onchange={setResolution}
								/>
							</div>
						</Disclosure>
					{:else if kind === 'audio'}
						<SelectRow
							label={m.video_editor_export_container()}
							value={audioFormat}
							options={[
								{ value: 'aac', label: 'AAC' },
								{ value: 'wav', label: 'WAV' },
								{
									value: 'mp3',
									label:
										audioEncoderSupport.mp3 === false
											? `MP3 ${m.video_editor_export_codec_unavailable()}`
											: 'MP3',
									disabled: audioEncoderSupport.mp3 !== true
								}
							]}
							onchange={(value) => {
								if (value === 'aac' || value === 'wav' || value === 'mp3') audioFormat = value;
							}}
						/>
					{:else}
						<SelectRow
							label={m.video_editor_export_container()}
							value={framesFormat}
							options={[
								{ value: 'png-sequence', label: m.video_editor_export_format_png_sequence() },
								{ value: 'jpeg-sequence', label: m.video_editor_export_format_jpeg_sequence() },
								{
									value: 'webp-sequence',
									label: m.video_editor_export_format_webp_sequence(),
									disabled: webpSupported === false
								}
							]}
							onchange={(value) => {
								if (
									value === 'png-sequence' ||
									value === 'jpeg-sequence' ||
									value === 'webp-sequence'
								)
									framesFormat = value;
							}}
						/>
						{#if framesFormat !== 'png-sequence'}
							<SegmentedRow
								label={m.video_editor_export_jpeg_quality()}
								value={quality}
								options={[
									{ value: 'draft', label: m.video_editor_export_quality_draft() },
									{ value: 'standard', label: m.video_editor_local_music_standard() },
									{ value: 'high', label: m.common_high() }
								]}
								onchange={setQuality}
							/>
						{/if}
						<SelectRow
							label={m.video_editor_export_resolution()}
							value={resolution}
							options={resolutionOptions}
							onchange={setResolution}
						/>
						{#if getDirectoryPickerAvailable()}
							<SegmentedRow
								label={m.video_editor_export_sequence_destination()}
								value={sequenceDestination}
								options={[
									{ value: 'zip', label: m.video_editor_export_sequence_destination_zip() },
									{
										value: 'directory',
										label: m.video_editor_saved_exports_folder()
									}
								]}
								onchange={(value) => (sequenceDestination = value)}
							/>
						{/if}
					{/if}
					{#if hasCaptions && kind === 'video'}
						<SelectRow
							label={m.video_editor_speech_captions()}
							value={subtitleMode}
							options={[
								{ value: 'burn', label: m.video_editor_export_captions_burn() },
								{ value: 'sidecar', label: m.video_editor_export_captions_sidecar() },
								{ value: 'embedded', label: m.video_editor_export_captions_embedded() },
								{ value: 'none', label: m.video_editor_export_captions_off() }
							]}
							onchange={(value) => {
								if (
									value === 'burn' ||
									value === 'sidecar' ||
									value === 'embedded' ||
									value === 'none'
								)
									subtitleMode = value;
							}}
						/>
					{/if}
					{#if hasChapters && kind !== 'frames' && exportProject}
						{#key selectedSequenceId}
							<ExportChapters markers={timeline?.markers ?? []} {fps} {range} />
						{/key}
					{/if}
				</div>
			</div>
			{#if submitError}
				<InlineNotice class="mt-4" tone="error" size="compact" message={submitError} />
			{/if}
		</div>
		<footer
			class="flex shrink-0 flex-col-reverse gap-2 border-t border-[var(--video-editor-border)] bg-[var(--video-editor-control)]/40 px-4 py-3 sm:flex-row sm:items-center"
			data-export-actions
		>
			<Button variant="ghost" class="sm:-ms-2 sm:me-auto" onclick={() => (open = false)}>
				{m.common_close()}
			</Button>
			<Tip label={canPost ? '' : m.video_editor_export_post_unavailable()}>
				{#snippet trigger(props)}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<span {...props} class="flex sm:inline-flex" tabindex={canPost ? undefined : 0}>
						<Button
							class="flex-1 sm:flex-none"
							variant={intent === 'post' ? 'default' : 'outline'}
							disabled={!canPost || !preflight.canExport}
							data-export-post
							onclick={() => void submit('post')}
						>
							<ThemeIcon role="send" />
							{m.video_editor_use_in_post()}
						</Button>
					</span>
				{/snippet}
			</Tip>
			<div class="flex">
				<Button
					class="flex-1 rounded-e-none"
					variant={intent === 'post' ? 'outline' : 'default'}
					disabled={!preflight.canExport}
					data-export-submit
					onclick={() => void submit('project')}
				>
					<ThemeIcon role="download" />
					{m.common_export()}
				</Button>
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								class="rounded-s-none border-s border-s-[color-mix(in_oklab,currentColor_25%,transparent)] px-2"
								variant={intent === 'post' ? 'outline' : 'default'}
								disabled={!preflight.canExport || kind === 'frames'}
								aria-label={m.video_editor_export_more()}
							>
								<ThemeIcon role="chevron-down" />
							</Button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content align="end" class="video-editor-theme min-w-56">
						<DropdownMenu.Label>{m.video_editor_queue_segments()}</DropdownMenu.Label>
						<DropdownMenu.Item
							disabled={!hasChapters}
							onclick={() =>
								submitSegments(
									rangesFromMarkers(timeline?.markers ?? [], range.startFrame, range.endFrame)
								)}
						>
							{m.video_editor_queue_per_marker()}
						</DropdownMenu.Item>
						{#each [10, 30, 60] as seconds (seconds)}
							<DropdownMenu.Item
								onclick={() =>
									submitSegments(
										rangesFromFixedDuration(
											range.startFrame,
											range.endFrame,
											Math.max(1, Math.round(seconds * fps))
										)
									)}
							>
								{m.video_editor_queue_fixed_seconds({ seconds })}
							</DropdownMenu.Item>
						{/each}
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			</div>
		</footer>
	</Dialog.Content>
</Dialog.Root>
