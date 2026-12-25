<!-- Transport: play/pause, frame stepping, in/out, timecode -->
<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { onMount } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { createExportableSequences } from '../export/exportable-sequences';
	import { captureSnapshot } from '../timeline/commands/snapshot.svelte';
	import { sequenceStore } from '../sequences/sequence-store.svelte';
	import { createImageDesignFromFrame } from '../preview/frame-image-editor';
	import { m } from '#lib/paraglide/messages.js';
	import { mergeProps } from 'bits-ui';
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { Input } from '@openpost/ui/components/input';
	import { parseTimecodeInput } from '../timeline/utils/parse-timecode';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Popover from '@openpost/ui/components/popover';
	import { Slider } from '@openpost/ui/components/slider';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { playhead } from '#lib/video-editor/preview/playhead.svelte.ts';
	import { renderTimelineFrame } from '#lib/video-editor/media/render-export.ts';
	import { importGeneratedImage } from '#lib/video-editor/media/import.svelte.ts';
	import {
		buildFrameFileName,
		PREVIEW_ZOOM_PRESETS,
		zoomPreview
	} from '#lib/video-editor/preview/playback-settings.ts';
	import { previewPlaybackSettings } from '#lib/video-editor/preview/playback-settings.svelte.ts';
	import { resolvePreviewCaptureFrame } from '#lib/video-editor/preview/capture-frame.ts';
	import {
		formatTimelinePreviewTimecode,
		timelinePreviewScrub
	} from '#lib/video-editor/preview/timeline-preview-scrub.ts';
	import { adaptivePreviewQuality } from '#lib/video-editor/preview/adaptive-preview-quality.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { formatShortcutBinding, type EditorShortcutId } from '@openpost/editor-shared/settings';
	import TimelineVoiceoverControl from './timeline-voiceover-control.svelte';
	import OlderExportTimePopover from './older-export-time-popover.svelte';
	import {
		getCachedExportReceipts,
		listExportReceipts,
		subscribeExportReceipts,
		type ExportReceiptMap
	} from '../export/export-time-map';
	import { voiceoverRecorder } from '#lib/video-editor/recorder/voiceover-recorder.svelte.ts';
	import {
		setCurrentFrame,
		setInPoint,
		setOutPoint
	} from '#lib/video-editor/timeline/actions/items.ts';
	import type { ProjectAssetImporter } from '@openpost/editor-shared/media';
	import { downloadBlob } from '@openpost/editor-shared/download-blob';

	let {
		projectId,
		workspaceId = '',
		importProjectAsset,
		onvoiceoverinserted = () => {},
		theaterActive = false,
		ontoggletheater = () => {}
	}: {
		projectId: string;
		workspaceId?: string;
		importProjectAsset?: ProjectAssetImporter;
		onvoiceoverinserted?: (itemId: string) => void;
		theaterActive?: boolean;
		ontoggletheater?: () => void;
	} = $props();

	const playing = $derived(editorSession.isPlaying);
	const fps = $derived(editorSession.fps);
	const totalFrames = $derived(sequenceStore.activeDurationInFrames);
	const monitorPercent = $derived(Math.round(previewPlaybackSettings.volume * 100));
	const zoomLabel = $derived(
		previewPlaybackSettings.zoom === -1
			? m.video_editor_preview_zoom_fit()
			: `${Math.round(previewPlaybackSettings.zoom * 100)}%`
	);
	const adaptiveQualityPercent = $derived(Math.round(adaptivePreviewQuality.scale * 100));
	const qualityLabel = $derived(
		previewPlaybackSettings.previewQuality === 'auto'
			? `${m.video_editor_quality_auto()}${adaptiveQualityPercent < 100 ? ` ${adaptiveQualityPercent}%` : ''}`
			: m.video_editor_quality_full()
	);
	let fullscreen = $state(false);
	// Below 520px (900px with touch-sized buttons) the bar hides its step, stop
	// and preview zoom buttons; the options menu then lists the transport ones.
	const touch = new MediaQuery('pointer: coarse');
	let barWidth = $state(0);
	const compact = $derived(barWidth > 0 && barWidth < (touch.current ? 900 : 520));

	function shortcut(id: EditorShortcutId): string {
		const binding = keyboardShortcuts.bindings[id];
		return binding ? formatShortcutBinding(binding) : '';
	}
	let fullscreenPortalTarget = $state<HTMLElement | null>(null);
	let savingFrame = $state(false);

	const timecode = $derived(
		formatTimelinePreviewTimecode($timelinePreviewScrub.frame ?? playhead.frame, fps)
	);
	const durationTimecode = $derived(formatTimelinePreviewTimecode(totalFrames, fps));
	// Avoid calling paraglide (which reads document.cookie) on every playback frame.
	const goToTimeLabel = $derived(m.video_editor_go_to_time());

	let timeDraft = $state<string | null>(null);
	let timeInvalid = $state(false);
	let timeInput = $state<HTMLInputElement | null>(null);
	let olderExports = $state<ExportReceiptMap[]>([]);
	let olderExportMode = $state(false);

	function startTimeEdit(): void {
		editorSession.pausePlayback();
		timeInvalid = false;
		olderExportMode = false;
		timeDraft = timecode;
		requestAnimationFrame(() => {
			timeInput?.focus();
			timeInput?.select();
		});
	}

	function closeTimeEdit(): void {
		timeDraft = null;
		olderExportMode = false;
	}

	$effect(() => {
		const id = projectId;
		if (!id) {
			olderExports = [];
			return;
		}
		olderExports = getCachedExportReceipts(id);
		let active = true;
		const refresh = () => {
			void listExportReceipts(id).then((list) => {
				if (active) olderExports = list;
			});
		};
		refresh();
		const unsubscribe = subscribeExportReceipts((changedId) => {
			if (changedId === id && active) olderExports = getCachedExportReceipts(id);
		});
		return () => {
			active = false;
			unsubscribe();
		};
	});

	function timeKeydown(event: KeyboardEvent): void {
		event.stopPropagation();
		if (event.key === 'Escape') {
			event.preventDefault();
			timeDraft = null;
			return;
		}
		if (event.key !== 'Enter') return;
		event.preventDefault();
		const frame = parseTimecodeInput(timeDraft ?? '', fps, timelineStore.currentFrame);
		if (frame === null) {
			timeInvalid = true;
			return;
		}
		setCurrentFrame(Math.min(frame, Math.max(0, totalFrames)));
		timeDraft = null;
	}

	function previewElement(): HTMLElement | null {
		return document.querySelector<HTMLElement>('[data-video-preview]');
	}

	async function toggleFullscreen(): Promise<void> {
		const preview = previewElement();
		if (!preview) return;
		try {
			if (document.fullscreenElement === preview) await document.exitFullscreen();
			else await preview.requestFullscreen();
		} catch {
			showToast(m.video_editor_fullscreen_failed(), 'error');
		}
	}

	async function saveCurrentFrame(
		destination: 'download' | 'image-editor' = 'download'
	): Promise<void> {
		if (savingFrame || !editorSession.project) return;
		savingFrame = true;
		try {
			const activeId = sequenceStore.activeSequenceId;
			const project = createExportableSequences(
				$state.snapshot(editorSession.project),
				captureSnapshot(),
				activeId
			).find((entry) => entry.id === activeId)!.project;
			const targetWorkspace = workspaceId;
			const frame = resolvePreviewCaptureFrame({
				currentFrame: timelineStore.currentFrame,
				previewFrame: $timelinePreviewScrub.frame,
				isPlaying: editorSession.isPlaying
			});
			const fileName = buildFrameFileName(frame, fps, totalFrames);
			if (destination === 'image-editor') editorSession.pausePlayback();
			const blob = await renderTimelineFrame(project, frame);
			if (destination === 'image-editor') {
				await editorSession.saveNow();
				if (editorSession.saveError) throw new Error(editorSession.saveError);
				const id = await createImageDesignFromFrame(
					new File([blob], fileName, { type: 'image/png' }),
					targetWorkspace
				);
				if (projectId !== project.id || workspaceId !== targetWorkspace) return;
				await goto(resolveAppPath(`/image-editor/${id}`));
				return;
			}
			downloadBlob(blob, fileName);
			try {
				await importGeneratedImage(new File([blob], fileName, { type: 'image/png' }), {
					projectId: project.id,
					width: project.metadata.width,
					height: project.metadata.height,
					tags: ['frame-capture'],
					importAsset: importProjectAsset
				});
			} catch (error) {
				showToast(toUserMessage(error, m.video_editor_frame_downloaded_not_saved()), 'error');
				return;
			}
			showToast(m.video_editor_frame_saved({ name: fileName }), 'success');
		} catch (error) {
			showToast(toUserMessage(error, m.video_editor_frame_save_failed()), 'error');
		} finally {
			savingFrame = false;
		}
	}

	onMount(() => {
		const syncFullscreen = () => {
			const preview = previewElement();
			fullscreen = document.fullscreenElement === preview;
			fullscreenPortalTarget = fullscreen ? preview : null;
		};
		document.addEventListener('fullscreenchange', syncFullscreen);
		return () => document.removeEventListener('fullscreenchange', syncFullscreen);
	});
</script>

<div
	class="flex h-12 shrink-0 flex-nowrap items-center gap-1 overflow-hidden border-t border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] px-1.5 py-0 text-[var(--video-editor-text)] sm:gap-1 sm:px-2 md:h-8 [@media(pointer:coarse)]:h-12"
	data-video-transport
	bind:clientWidth={barWidth}
	data-voiceover-active={voiceoverRecorder.sessionOpen}
>
	<div class="flex shrink-0 items-center gap-0.5">
		<Button
			class="hidden @min-[520px]/program:inline-flex [@media(pointer:coarse)]:@max-[899px]/program:hidden"
			size="icon-xs"
			variant="ghost"
			disabled={timelineStore.seekLocked}
			aria-label={m.video_editor_go_to_start()}
			onclick={() => setCurrentFrame(0)}
		>
			<ProtectedIcon icon="editor-skip-back" />
		</Button>
		<Button
			class="hidden @min-[520px]/program:inline-flex [@media(pointer:coarse)]:@max-[899px]/program:hidden"
			size="icon-xs"
			variant="ghost"
			disabled={timelineStore.seekLocked}
			aria-label={m.video_editor_step_back()}
			onclick={() => setCurrentFrame(timelineStore.currentFrame - 1)}
		>
			<ThemeIcon role="chevron-left" />
		</Button>
		<Button
			class="voiceover-secondary"
			variant="ghost"
			size="icon-xs"
			aria-label={playing ? m.video_editor_pause() : m.video_editor_play()}
			onclick={() =>
				playing
					? editorSession.pausePlayback()
					: editorSession.startPlayback({
							start: timelineStore.inPoint ?? 0,
							end: timelineStore.outPoint ?? Math.max(totalFrames, 1),
							loop: true
						})}
		>
			{#if playing}<ProtectedIcon icon="pause" />{:else}<ProtectedIcon icon="play" />{/if}
		</Button>
		<Button
			class="hidden @min-[520px]/program:inline-flex [@media(pointer:coarse)]:@max-[899px]/program:hidden"
			size="icon-xs"
			variant="ghost"
			disabled={timelineStore.seekLocked}
			aria-label={m.video_editor_stop()}
			onclick={() => editorSession.stopPlayback()}
		>
			<ProtectedIcon icon="editor-stop" />
		</Button>
		<Button
			class="hidden @min-[520px]/program:inline-flex [@media(pointer:coarse)]:@max-[899px]/program:hidden"
			size="icon-xs"
			variant="ghost"
			disabled={timelineStore.seekLocked}
			aria-label={m.video_editor_step_forward()}
			onclick={() => setCurrentFrame(timelineStore.currentFrame + 1)}
		>
			<ThemeIcon role="chevron-right" />
		</Button>
		<TimelineVoiceoverControl {projectId} oninserted={onvoiceoverinserted} />

		<div class="voiceover-secondary contents">
			<Popover.Root>
				<Popover.Trigger>
					{#snippet child({ props: popoverProps })}
						<Button
							{...popoverProps}
							size="icon-xs"
							variant="ghost"
							aria-label={m.video_editor_monitor_volume()}
						>
							{#if previewPlaybackSettings.muted || previewPlaybackSettings.volume === 0}
								<ProtectedIcon icon="editor-volume-muted" />
							{:else if previewPlaybackSettings.volume < 0.5}
								<ProtectedIcon icon="editor-volume-low" />
							{:else}
								<ProtectedIcon icon="editor-volume-high" />
							{/if}
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content side="top" class="video-editor-theme w-56 space-y-2 p-3">
					<div class="flex items-center gap-2">
						<Button
							size="icon-xs"
							variant="ghost"
							aria-label={previewPlaybackSettings.muted
								? m.video_editor_monitor_unmute()
								: m.video_editor_monitor_mute()}
							onclick={() => previewPlaybackSettings.toggleMute()}
						>
							{#if previewPlaybackSettings.muted}<ProtectedIcon
									icon="editor-volume-muted"
								/>{:else}<ProtectedIcon icon="editor-volume-high" />{/if}
						</Button>
						<Slider
							value={previewPlaybackSettings.muted ? 0 : previewPlaybackSettings.volume}
							min={0}
							max={1}
							step={0.01}
							ariaLabel={m.video_editor_monitor_volume()}
							onValueChange={(value) => previewPlaybackSettings.setVolume(value)}
						/>
						<span class="w-9 text-end text-xs text-muted-foreground tabular-nums">
							{previewPlaybackSettings.muted
								? m.video_editor_monitor_mute_short()
								: `${monitorPercent}%`}
						</span>
					</div>
				</Popover.Content>
			</Popover.Root>
		</div>
	</div>

	<span class="voiceover-secondary shrink-0 font-mono text-xs whitespace-nowrap tabular-nums">
		{#if $timelinePreviewScrub.frame !== null}<span class="me-1 text-muted-foreground"
				>{m.video_editor_skim_time()}</span
			>{/if}
		{#if timeDraft !== null && olderExports.length === 0}
			<Input
				bind:ref={timeInput}
				class="h-6 w-[13ch] rounded px-1 font-mono text-xs tabular-nums"
				aria-label={m.video_editor_go_to_time()}
				aria-invalid={timeInvalid}
				spellcheck="false"
				autocomplete="off"
				bind:value={timeDraft}
				oninput={() => (timeInvalid = false)}
				onkeydown={timeKeydown}
				onblur={closeTimeEdit}
			/>
		{:else if olderExports.length > 0}
			<Popover.Root
				open={timeDraft !== null}
				onOpenChange={(open) => {
					if (open) startTimeEdit();
					else closeTimeEdit();
				}}
			>
				<Popover.Trigger>
					{#snippet child({ props })}
						<button
							{...props}
							type="button"
							class="rounded px-1 font-medium text-[var(--video-editor-text)] hover:bg-[var(--video-editor-control)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
							aria-label={`${goToTimeLabel}, ${timecode} / ${durationTimecode}`}
							data-transport-timecode
						>
							{timecode}
						</button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content
					side="top"
					align="start"
					class="video-editor-theme w-[min(17rem,calc(100vw-1.5rem))] space-y-2 border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-2.5 text-[var(--video-editor-text)]"
					data-density="editor"
				>
					{#if olderExportMode}
						<div class="flex items-center justify-between gap-2">
							<span class="text-xs font-medium">{m.video_editor_go_to_older_export_time()}</span>
							<button
								type="button"
								class="text-xs text-[var(--video-editor-muted)] hover:text-[var(--video-editor-text)]"
								onclick={() => {
									olderExportMode = false;
									requestAnimationFrame(() => timeInput?.focus());
								}}
							>
								{m.common_back()}
							</button>
						</div>
						<OlderExportTimePopover receipts={olderExports} onclose={closeTimeEdit} />
					{:else}
						<Input
							bind:ref={timeInput}
							class="h-7 w-full rounded px-2 font-mono text-xs tabular-nums"
							aria-label={m.video_editor_go_to_time()}
							aria-invalid={timeInvalid}
							spellcheck="false"
							autocomplete="off"
							bind:value={timeDraft}
							oninput={() => (timeInvalid = false)}
							onkeydown={timeKeydown}
						/>
						<button
							type="button"
							class="w-full rounded px-1.5 py-1 text-start text-xs text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
							data-go-to-older-export-trigger
							onclick={() => (olderExportMode = true)}
						>
							{m.video_editor_go_to_older_export_time()}
						</button>
					{/if}
				</Popover.Content>
			</Popover.Root>
		{:else}
			<Tip label={goToTimeLabel}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="rounded px-1 font-medium text-[var(--video-editor-text)] hover:bg-[var(--video-editor-control)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
						aria-label={`${goToTimeLabel}, ${timecode} / ${durationTimecode}`}
						data-transport-timecode
						onclick={startTimeEdit}>{timecode}</button
					>
				{/snippet}
			</Tip>
		{/if}
		<span
			class="text-[var(--video-editor-muted)] max-[479px]:hidden [@media(pointer:coarse)]:@max-[639px]/program:hidden"
			><span class="mx-0.5 opacity-50" aria-hidden="true">/</span>{durationTimecode}</span
		>
	</span>

	<div class="voiceover-secondary ms-auto flex shrink-0 items-center gap-0.5">
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props: menuProps })}
					<Button
						{...menuProps}
						size="icon-xs"
						variant="ghost"
						aria-label={m.video_editor_preview_options()}
					>
						<ThemeIcon role="more-horizontal" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content
				align="end"
				side="top"
				collisionPadding={8}
				class="transport-overflow video-editor-theme max-h-(--bits-dropdown-menu-content-available-height) min-w-60 overflow-y-auto overscroll-contain"
				portalProps={fullscreenPortalTarget ? { to: fullscreenPortalTarget } : undefined}
			>
				<!-- Only controls that collapsed off the bar, then the view and frame options. -->
				{#if compact}
					<DropdownMenu.Group>
						<DropdownMenu.Item
							disabled={timelineStore.seekLocked}
							onclick={() => setCurrentFrame(0)}
						>
							{m.video_editor_go_to_start()}
							<DropdownMenu.Shortcut>{shortcut('GO_TO_START')}</DropdownMenu.Shortcut>
						</DropdownMenu.Item>
						<DropdownMenu.Item
							disabled={timelineStore.seekLocked}
							onclick={() => setCurrentFrame(timelineStore.currentFrame - 1)}
						>
							{m.video_editor_step_back()}
							<DropdownMenu.Shortcut>{shortcut('PREVIOUS_FRAME')}</DropdownMenu.Shortcut>
						</DropdownMenu.Item>
						<DropdownMenu.Item
							disabled={timelineStore.seekLocked}
							onclick={() => setCurrentFrame(timelineStore.currentFrame + 1)}
						>
							{m.video_editor_step_forward()}
							<DropdownMenu.Shortcut>{shortcut('NEXT_FRAME')}</DropdownMenu.Shortcut>
						</DropdownMenu.Item>
						<DropdownMenu.Item
							disabled={timelineStore.seekLocked}
							onclick={() => editorSession.stopPlayback()}
						>
							{m.video_editor_stop()}
						</DropdownMenu.Item>
					</DropdownMenu.Group>
					<DropdownMenu.Separator />
				{/if}
				<DropdownMenu.Group>
					<DropdownMenu.CheckboxItem
						checked={previewPlaybackSettings.safeArea}
						onCheckedChange={(on) => previewPlaybackSettings.setSafeArea(on)}
					>
						{m.video_editor_preview_safe_area()}
					</DropdownMenu.CheckboxItem>
					<DropdownMenu.CheckboxItem checked={theaterActive} onCheckedChange={ontoggletheater}>
						{m.video_editor_theater_mode()}
						<DropdownMenu.Shortcut>{shortcut('TOGGLE_THEATER_MODE')}</DropdownMenu.Shortcut>
					</DropdownMenu.CheckboxItem>
				</DropdownMenu.Group>
				<DropdownMenu.Separator />
				<DropdownMenu.Group>
					<DropdownMenu.Item onclick={() => setInPoint(timelineStore.currentFrame)}>
						{m.video_editor_mark_in()}
						<DropdownMenu.Shortcut>{shortcut('MARK_IN')}</DropdownMenu.Shortcut>
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={() => setOutPoint(timelineStore.currentFrame)}>
						{m.video_editor_mark_out()}
						<DropdownMenu.Shortcut>{shortcut('MARK_OUT')}</DropdownMenu.Shortcut>
					</DropdownMenu.Item>
					{#if timelineStore.inPoint !== null || timelineStore.outPoint !== null}
						<DropdownMenu.Item
							onclick={() => {
								setInPoint(null);
								setOutPoint(null);
							}}
						>
							{m.video_editor_clear_marks()}
							<DropdownMenu.Shortcut>{shortcut('CLEAR_IN_OUT')}</DropdownMenu.Shortcut>
						</DropdownMenu.Item>
					{/if}
				</DropdownMenu.Group>
				<DropdownMenu.Separator />
				<DropdownMenu.Group>
					<DropdownMenu.Item
						disabled={savingFrame || totalFrames === 0}
						onclick={() => void saveCurrentFrame()}
					>
						{m.video_editor_save_frame()}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						disabled={savingFrame || totalFrames === 0}
						onclick={() => void saveCurrentFrame('image-editor')}
					>
						{m.video_editor_frame_open_image()}
					</DropdownMenu.Item>
				</DropdownMenu.Group>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props: menuProps })}
					<Tip
						label={`${m.video_editor_preview_quality()}: ${qualityLabel}`}
						hint={m.video_editor_preview_quality_hint()}
					>
						{#snippet trigger(tipProps)}
							<Button
								{...mergeProps(menuProps, tipProps)}
								size="icon-xs"
								variant="ghost"
								class="max-[359px]:hidden"
								aria-label={m.video_editor_preview_quality()}
								data-preview-quality-scale={previewPlaybackSettings.previewQuality === 'auto'
									? adaptivePreviewQuality.scale
									: 1}
							>
								<ProtectedIcon icon="editor-speed" />
							</Button>
						{/snippet}
					</Tip>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content
				align="end"
				side="top"
				class="video-editor-theme min-w-44"
				portalProps={fullscreenPortalTarget ? { to: fullscreenPortalTarget } : undefined}
			>
				<DropdownMenu.Item onclick={() => previewPlaybackSettings.setPreviewQuality('auto')}>
					<span class="flex-1">{m.video_editor_quality_auto()}</span>
					{#if previewPlaybackSettings.previewQuality === 'auto' && adaptiveQualityPercent < 100}
						<span class="text-xs text-muted-foreground tabular-nums">{adaptiveQualityPercent}%</span
						>
					{/if}
					{#if previewPlaybackSettings.previewQuality === 'auto'}<ThemeIcon role="check" />{/if}
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => previewPlaybackSettings.setPreviewQuality('full')}>
					<span class="flex-1">{m.video_editor_quality_full()}</span>
					{#if previewPlaybackSettings.previewQuality === 'full'}<ThemeIcon role="check" />{/if}
				</DropdownMenu.Item>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
		<Button
			class="hidden @min-[520px]/program:inline-flex [@media(pointer:coarse)]:@max-[899px]/program:hidden"
			size="icon-xs"
			variant="ghost"
			aria-label={m.video_editor_preview_zoom_out()}
			onclick={() =>
				previewPlaybackSettings.setZoom(zoomPreview(previewPlaybackSettings.zoom, 'out'))}
		>
			<ProtectedIcon icon="editor-zoom-out" />
		</Button>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						size="xs"
						variant="ghost"
						class="min-w-10 gap-0.5 px-1 tabular-nums max-[479px]:hidden"
						aria-label={m.video_editor_preview_zoom({ zoom: zoomLabel })}
					>
						{zoomLabel}
						<ThemeIcon role="chevron-down" class="size-3 opacity-70" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content
				align="end"
				side="top"
				class="video-editor-theme min-w-28"
				portalProps={fullscreenPortalTarget ? { to: fullscreenPortalTarget } : undefined}
			>
				{#each PREVIEW_ZOOM_PRESETS as preset (preset)}
					<DropdownMenu.Item onclick={() => previewPlaybackSettings.setZoom(preset)}>
						<span class="flex-1">
							{preset === -1 ? m.video_editor_preview_zoom_fit() : `${preset * 100}%`}
						</span>
						{#if previewPlaybackSettings.zoom === preset}<ThemeIcon role="check" />{/if}
					</DropdownMenu.Item>
				{/each}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
		<Button
			class="hidden @min-[520px]/program:inline-flex [@media(pointer:coarse)]:@max-[899px]/program:hidden"
			size="icon-xs"
			variant="ghost"
			aria-label={m.video_editor_preview_zoom_in()}
			onclick={() =>
				previewPlaybackSettings.setZoom(zoomPreview(previewPlaybackSettings.zoom, 'in'))}
		>
			<ProtectedIcon icon="editor-zoom-in" />
		</Button>
		<Button
			size="icon-xs"
			variant="ghost"
			aria-label={fullscreen ? m.video_editor_exit_fullscreen() : m.video_editor_enter_fullscreen()}
			onclick={() => void toggleFullscreen()}
		>
			{#if fullscreen}<ProtectedIcon icon="editor-exit-fullscreen" />{:else}<ProtectedIcon
					icon="editor-fullscreen"
				/>{/if}
		</Button>
		<Tip
			label={theaterActive
				? m.video_editor_exit_theater_mode()
				: m.video_editor_enter_theater_mode()}
			shortcut={shortcut('TOGGLE_THEATER_MODE')}
		>
			{#snippet trigger(props)}
				<Button
					{...props}
					size="icon-xs"
					variant={theaterActive ? 'secondary' : 'ghost'}
					class="hidden @min-[520px]/program:inline-flex [@media(pointer:coarse)]:@max-[899px]/program:hidden"
					aria-label={theaterActive
						? m.video_editor_exit_theater_mode()
						: m.video_editor_enter_theater_mode()}
					aria-pressed={theaterActive}
					data-layout-toggle="theater"
					onclick={ontoggletheater}
				>
					{#if theaterActive}<ThemeIcon role="eye-off" />{:else}<ThemeIcon role="eye" />{/if}
				</Button>
			{/snippet}
		</Tip>
	</div>
</div>

<style>
	@container program (max-width: 519px) {
		[data-video-transport][data-voiceover-active='true'] .voiceover-secondary {
			display: none;
		}
	}

	@media (pointer: coarse) {
		:global(.transport-overflow [data-slot='dropdown-menu-item']),
		:global(.transport-overflow [data-slot='dropdown-menu-checkbox-item']),
		:global(.transport-overflow [data-slot='dropdown-menu-sub-trigger']) {
			min-height: 2.75rem;
		}
	}
</style>
