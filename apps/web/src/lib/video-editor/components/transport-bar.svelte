<!-- Transport: play/pause, frame stepping, in/out, timecode -->
<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { createExportableSequences } from '../export/exportable-sequences';
	import { captureSnapshot } from '../timeline/commands/snapshot.svelte';
	import { sequenceStore } from '../sequences/sequence-store.svelte';
	import { createImageDesignFromFrame } from '../preview/frame-image-editor';
	import { m } from '#lib/paraglide/messages.js';
	import { mergeProps } from 'bits-ui';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { parseTimecodeInput } from '../timeline/utils/parse-timecode';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import { Slider } from '#lib/components/ui/slider/index.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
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
	import { voiceoverRecorder } from '#lib/video-editor/recorder/voiceover-recorder.svelte.ts';
	import {
		setCurrentFrame,
		setInPoint,
		setOutPoint
	} from '#lib/video-editor/timeline/actions/items.ts';
	import type { ProjectAssetImporter } from '@openpost/editor-shared/media';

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
	// Below 520px the bar hides its step, stop and preview zoom buttons; the
	// options menu then lists the transport ones it hid.
	let barWidth = $state(0);
	const compact = $derived(barWidth > 0 && barWidth < 520);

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

	let timeDraft = $state<string | null>(null);
	let timeInvalid = $state(false);
	let timeInput = $state<HTMLInputElement | null>(null);

	function startTimeEdit(): void {
		editorSession.pausePlayback();
		timeInvalid = false;
		timeDraft = timecode;
		requestAnimationFrame(() => {
			timeInput?.focus();
			timeInput?.select();
		});
	}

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

	function downloadBlob(blob: Blob, fileName: string): void {
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = fileName;
		document.body.appendChild(anchor);
		anchor.click();
		anchor.remove();
		setTimeout(() => URL.revokeObjectURL(url), 0);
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
	class="flex h-12 shrink-0 flex-nowrap items-center gap-1 overflow-hidden border-t border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] px-2 py-0 text-[var(--video-editor-text)] sm:gap-1.5 sm:px-2 md:h-8 [@media(pointer:coarse)]:h-12"
	data-video-transport
	bind:clientWidth={barWidth}
	data-voiceover-active={voiceoverRecorder.sessionOpen}
>
	<div class="flex shrink-0 items-center gap-1">
		<Tip label={m.video_editor_go_to_start()} shortcut={shortcut('GO_TO_START')}>
			{#snippet trigger(props)}
				<Button
					{...props}
					class="hidden @min-[520px]/program:inline-flex"
					size="icon-xs"
					variant="ghost"
					disabled={timelineStore.seekLocked}
					aria-label={m.video_editor_go_to_start()}
					onclick={() => setCurrentFrame(0)}
				>
					<ProtectedIcon icon="editor-skip-back" />
				</Button>
			{/snippet}
		</Tip>
		<Tip label={m.video_editor_step_back()} shortcut={shortcut('PREVIOUS_FRAME')}>
			{#snippet trigger(props)}
				<Button
					{...props}
					class="hidden @min-[520px]/program:inline-flex"
					size="icon-xs"
					variant="ghost"
					disabled={timelineStore.seekLocked}
					aria-label={m.video_editor_step_back()}
					onclick={() => setCurrentFrame(timelineStore.currentFrame - 1)}
				>
					<ThemeIcon role="chevron-left" />
				</Button>
			{/snippet}
		</Tip>
		<Tip
			label={playing ? m.video_editor_pause() : m.video_editor_play()}
			shortcut={shortcut('PLAY_PAUSE')}
		>
			{#snippet trigger(props)}
				<Button
					{...props}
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
			{/snippet}
		</Tip>
		<Tip label={m.video_editor_stop()}>
			{#snippet trigger(props)}
				<Button
					{...props}
					class="hidden @min-[520px]/program:inline-flex"
					size="icon-xs"
					variant="ghost"
					disabled={timelineStore.seekLocked}
					aria-label={m.video_editor_stop()}
					onclick={() => editorSession.stopPlayback()}
				>
					<ProtectedIcon icon="editor-stop" />
				</Button>
			{/snippet}
		</Tip>
		<Tip label={m.video_editor_step_forward()} shortcut={shortcut('NEXT_FRAME')}>
			{#snippet trigger(props)}
				<Button
					{...props}
					class="hidden @min-[520px]/program:inline-flex"
					size="icon-xs"
					variant="ghost"
					disabled={timelineStore.seekLocked}
					aria-label={m.video_editor_step_forward()}
					onclick={() => setCurrentFrame(timelineStore.currentFrame + 1)}
				>
					<ThemeIcon role="chevron-right" />
				</Button>
			{/snippet}
		</Tip>
		<TimelineVoiceoverControl {projectId} oninserted={onvoiceoverinserted} />

		<div class="voiceover-secondary contents">
			<Popover.Root>
				<Popover.Trigger>
					{#snippet child({ props: popoverProps })}
						<Tip
							label={previewPlaybackSettings.muted
								? m.video_editor_monitor_muted()
								: m.video_editor_monitor_percent({ percent: monitorPercent })}
						>
							{#snippet trigger(tipProps)}
								<Button
									{...mergeProps(popoverProps, tipProps)}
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
						</Tip>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content side="top" class="video-editor-theme w-56 space-y-2 p-3">
					<div class="flex items-center gap-2">
						<Tip
							label={previewPlaybackSettings.muted
								? m.video_editor_monitor_unmute()
								: m.video_editor_monitor_mute()}
						>
							{#snippet trigger(props)}
								<Button
									{...props}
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
							{/snippet}
						</Tip>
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
		{#if timeDraft !== null}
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
				onblur={() => (timeDraft = null)}
			/>
		{:else}
			<Tip label={m.video_editor_go_to_time()}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="rounded px-1 hover:bg-[var(--video-editor-control)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
						aria-label={`${m.video_editor_go_to_time()}, ${timecode} / ${durationTimecode}`}
						data-transport-timecode
						onclick={startTimeEdit}>{timecode}</button
					>
				{/snippet}
			</Tip>
		{/if}
		<span class="text-muted-foreground max-[479px]:hidden">/ {durationTimecode}</span>
	</span>

	<div class="voiceover-secondary ms-auto flex shrink-0 items-center gap-1">
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props: menuProps })}
					<Tip label={m.video_editor_preview_options()}>
						{#snippet trigger(tipProps)}
							<Button
								{...mergeProps(menuProps, tipProps)}
								size="icon-xs"
								variant="ghost"
								aria-label={m.video_editor_preview_options()}
							>
								<ThemeIcon role="more-horizontal" />
							</Button>
						{/snippet}
					</Tip>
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
		<Tip label={m.video_editor_preview_zoom_out()}>
			{#snippet trigger(props)}
				<Button
					{...props}
					class="hidden @min-[520px]/program:inline-flex"
					size="icon-xs"
					variant="ghost"
					aria-label={m.video_editor_preview_zoom_out()}
					onclick={() =>
						previewPlaybackSettings.setZoom(zoomPreview(previewPlaybackSettings.zoom, 'out'))}
				>
					<ProtectedIcon icon="editor-zoom-out" />
				</Button>
			{/snippet}
		</Tip>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						size="xs"
						variant="ghost"
						class="min-w-12 gap-0.5 px-1.5 tabular-nums max-[479px]:hidden"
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
		<Tip label={m.video_editor_preview_zoom_in()}>
			{#snippet trigger(props)}
				<Button
					{...props}
					class="hidden @min-[520px]/program:inline-flex"
					size="icon-xs"
					variant="ghost"
					aria-label={m.video_editor_preview_zoom_in()}
					onclick={() =>
						previewPlaybackSettings.setZoom(zoomPreview(previewPlaybackSettings.zoom, 'in'))}
				>
					<ProtectedIcon icon="editor-zoom-in" />
				</Button>
			{/snippet}
		</Tip>
		<Tip label={fullscreen ? m.video_editor_exit_fullscreen() : m.video_editor_enter_fullscreen()}>
			{#snippet trigger(props)}
				<Button
					{...props}
					size="icon-xs"
					variant="ghost"
					aria-label={fullscreen
						? m.video_editor_exit_fullscreen()
						: m.video_editor_enter_fullscreen()}
					onclick={() => void toggleFullscreen()}
				>
					{#if fullscreen}<ProtectedIcon icon="editor-exit-fullscreen" />{:else}<ProtectedIcon
							icon="editor-fullscreen"
						/>{/if}
				</Button>
			{/snippet}
		</Tip>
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
					class="hidden @min-[520px]/program:inline-flex"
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
