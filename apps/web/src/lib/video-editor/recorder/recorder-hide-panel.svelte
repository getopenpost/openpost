<!--
	Recorder Hide-an-area editor: draw boxes against the fitted video picture
	over a finished recording, pick Cover / Blur / Pixelate and an optional time
	range, preview live with requestVideoFrameCallback, and export locally through
	the Video Editor's streaming export engine.
-->
<script module lang="ts">
	export interface FittedPictureRect {
		left: number;
		top: number;
		width: number;
		height: number;
	}

	/** Compute the object-contain picture rectangle inside a stage container. */
	export function fittedPictureRect(
		stageWidth: number,
		stageHeight: number,
		videoWidth: number,
		videoHeight: number
	): FittedPictureRect {
		if (stageWidth <= 0 || stageHeight <= 0) {
			return { left: 0, top: 0, width: 0, height: 0 };
		}
		if (videoWidth <= 0 || videoHeight <= 0) {
			return { left: 0, top: 0, width: stageWidth, height: stageHeight };
		}
		const scale = Math.min(stageWidth / videoWidth, stageHeight / videoHeight);
		const width = videoWidth * scale;
		const height = videoHeight * scale;
		return {
			left: (stageWidth - width) * 0.5,
			top: (stageHeight - height) * 0.5,
			width,
			height
		};
	}
</script>

<script lang="ts">
	import { onDestroy } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ColorRow, NumberControl, SegmentedRow } from '#lib/components/editor-density/index.ts';
	import type { MediaMetadata } from '@openpost/editor-shared/media';
	import type { HideArea, HideAreaMode, HideAreaShape, NormalizedBox } from '../motion/types.ts';
	import { applyHideAreasToCanvas, resolveHideAreasAtTime } from '../motion/hide-render.ts';
	import { createBlankProject, createDefaultTracks } from '../project/defaults.ts';
	import { mediaPool } from '../media/pool.svelte.ts';

	let {
		videoUrl,
		blob,
		fileName,
		onclose
	}: {
		videoUrl: string;
		blob: Blob;
		fileName: string;
		onclose: () => void;
	} = $props();

	let stageEl = $state<HTMLDivElement | null>(null);
	let videoEl = $state<HTMLVideoElement | null>(null);
	let overlayCanvas = $state<HTMLCanvasElement | null>(null);
	let duration = $state(10);
	let currentTime = $state(0);
	let videoWidth = $state(0);
	let videoHeight = $state(0);
	let stageWidth = $state(0);
	let stageHeight = $state(0);
	let areas = $state<HideArea[]>([]);
	let selectedId = $state<string | null>(null);
	let drawing = $state(false);
	let activePointer: { id: number; target: HTMLButtonElement } | null = null;
	let startPt = $state<{ x: number; y: number } | null>(null);
	let endPt = $state<{ x: number; y: number } | null>(null);
	let exporting = $state(false);
	let exportProgress = $state(0);
	let error = $state('');
	let audioWarning = $state(false);
	let probedInfo = $state<{
		width: number;
		height: number;
		fps: number;
		duration: number;
		hasAudio: boolean;
		format: 'mp4' | 'webm';
		keepAudio: boolean;
	} | null>(null);
	let abortController: AbortController | null = null;
	let videoFrameHandle: number | null = null;
	let rafHandle: number | null = null;

	const activeArea = $derived(areas.find((a) => a.id === selectedId) ?? areas.at(-1));
	const pictureRect = $derived(fittedPictureRect(stageWidth, stageHeight, videoWidth, videoHeight));

	function clamp01(v: number): number {
		return Math.min(1, Math.max(0, v));
	}

	function measureStage(): void {
		if (!stageEl) return;
		const rect = stageEl.getBoundingClientRect();
		stageWidth = rect.width;
		stageHeight = rect.height;
	}

	function pointerToUnit(event: PointerEvent & { currentTarget: HTMLElement }) {
		const rect = event.currentTarget.getBoundingClientRect();
		const pic = fittedPictureRect(rect.width, rect.height, videoWidth, videoHeight);
		return {
			x: clamp01((event.clientX - rect.left - pic.left) / Math.max(1, pic.width)),
			y: clamp01((event.clientY - rect.top - pic.top) / Math.max(1, pic.height))
		};
	}

	const draftBox = $derived.by<NormalizedBox | null>(() => {
		if (!startPt || !endPt) return null;
		const x = Math.min(startPt.x, endPt.x);
		const y = Math.min(startPt.y, endPt.y);
		const width = Math.abs(endPt.x - startPt.x);
		const height = Math.abs(endPt.y - startPt.y);
		if (width < 0.01 || height < 0.01) return null;
		return { x, y, width, height };
	});

	const draftStyle = $derived.by(() => {
		if (!draftBox || pictureRect.width <= 0 || pictureRect.height <= 0) return '';
		const left = pictureRect.left + draftBox.x * pictureRect.width;
		const top = pictureRect.top + draftBox.y * pictureRect.height;
		const width = draftBox.width * pictureRect.width;
		const height = draftBox.height * pictureRect.height;
		return `left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
	});

	function paintPreview(timeOverride?: number): void {
		const video = videoEl;
		const canvas = overlayCanvas;
		if (!video || !canvas || !video.videoWidth || !video.videoHeight) return;
		const w = Math.min(960, video.videoWidth);
		const h = Math.round((w * video.videoHeight) / video.videoWidth);
		if (canvas.width !== w) canvas.width = w;
		if (canvas.height !== h) canvas.height = h;
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) return;
		ctx.clearRect(0, 0, w, h);
		const sampleTime = timeOverride ?? video.currentTime;
		const active = resolveHideAreasAtTime(areas, sampleTime);
		if (active.length === 0) return;
		ctx.drawImage(video, 0, 0, w, h);
		applyHideAreasToCanvas(ctx, w, h, active);
	}

	function stopFrameLoop(): void {
		const video = videoEl;
		if (videoFrameHandle !== null && video && 'cancelVideoFrameCallback' in video) {
			video.cancelVideoFrameCallback(videoFrameHandle);
		}
		videoFrameHandle = null;
		if (rafHandle !== null) {
			cancelAnimationFrame(rafHandle);
			rafHandle = null;
		}
	}

	function startFrameLoop(): void {
		stopFrameLoop();
		const video = videoEl;
		if (!video || video.paused || video.ended) return;
		if ('requestVideoFrameCallback' in video) {
			const onVideoFrame: VideoFrameRequestCallback = (_now, metadata) => {
				videoFrameHandle = null;
				currentTime = metadata.mediaTime;
				paintPreview(metadata.mediaTime);
				if (videoEl && !videoEl.paused && !videoEl.ended) {
					videoFrameHandle = videoEl.requestVideoFrameCallback(onVideoFrame);
				}
			};
			videoFrameHandle = video.requestVideoFrameCallback(onVideoFrame);
			return;
		}
		const tick = () => {
			rafHandle = null;
			if (!videoEl || videoEl.paused || videoEl.ended) return;
			currentTime = videoEl.currentTime;
			paintPreview(videoEl.currentTime);
			rafHandle = requestAnimationFrame(tick);
		};
		rafHandle = requestAnimationFrame(tick);
	}

	$effect(() => {
		void areas;
		void currentTime;
		paintPreview();
	});

	$effect(() => {
		const node = stageEl;
		if (!node) return;
		measureStage();
		if (!('ResizeObserver' in globalThis)) return;
		const observer = new ResizeObserver(() => measureStage());
		observer.observe(node);
		return () => observer.disconnect();
	});

	// Probe recording audio & codec capability up front so any sound limitation
	// is disclosed clearly before the user starts exporting.
	$effect(() => {
		const currentBlob = blob;
		let cancelled = false;
		audioWarning = false;
		probedInfo = null;
		void (async () => {
			try {
				const { ALL_FORMATS, BlobSource, canEncodeAudio, getFirstEncodableVideoCodec, Input } =
					await import('mediabunny');
				const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(currentBlob) });
				try {
					const videoTrack = await input.getPrimaryVideoTrack();
					if (!videoTrack || cancelled) return;
					const audioTrack = await input.getPrimaryAudioTrack();
					const probedDuration = await videoTrack.computeDuration();
					const stats = await videoTrack.computePacketStats(90);
					const fps =
						stats.averagePacketRate > 0 ? Math.min(60, Math.round(stats.averagePacketRate)) : 30;
					const width = Math.max(2, (videoTrack.displayWidth || videoTrack.codedWidth) & ~1);
					const height = Math.max(2, (videoTrack.displayHeight || videoTrack.codedHeight) & ~1);
					const bitrate = Math.max(1_500_000, Math.round(width * height * fps * 0.12));
					const mp4Codec = await getFirstEncodableVideoCodec(['avc', 'hevc'], {
						width,
						height,
						bitrate
					});
					const format: 'mp4' | 'webm' = mp4Codec ? 'mp4' : 'webm';
					const hasAudio = Boolean(audioTrack);
					// MP4 uses OpenPost's bundled AAC-LC encoder; WebM requires browser Opus encoding.
					const keepAudio = !hasAudio
						? false
						: format === 'mp4'
							? true
							: await canEncodeAudio('opus', { numberOfChannels: 2, sampleRate: 48_000 });
					if (cancelled) return;
					probedInfo = {
						width,
						height,
						fps,
						duration: probedDuration > 0 ? probedDuration : duration,
						hasAudio,
						format,
						keepAudio
					};
					audioWarning = hasAudio && !keepAudio;
				} finally {
					input.dispose();
				}
			} catch {
				// Non-media test blobs leave probe null; export probes again if invoked.
			}
		})();
		return () => {
			cancelled = true;
		};
	});

	function resetDrawing(): void {
		const pointer = activePointer;
		activePointer = null;
		drawing = false;
		startPt = null;
		endPt = null;
		if (pointer?.target.hasPointerCapture(pointer.id))
			pointer.target.releasePointerCapture(pointer.id);
	}

	function cancelPointer(event: PointerEvent): void {
		if (event.pointerId === activePointer?.id) resetDrawing();
	}

	function addBox(box: NormalizedBox): void {
		// Leave start/end unset so newly drawn areas cover the whole recording by default.
		const created: HideArea = {
			id: crypto.randomUUID(),
			mode: 'cover',
			shape: 'rectangle',
			strength: 0.65,
			color: '#000000',
			box,
			enabled: true
		};
		areas = [...areas, created];
		selectedId = created.id;
		resetDrawing();
	}

	function patchArea(id: string, patch: Partial<HideArea>): void {
		areas = areas.map((area) => (area.id === id ? { ...area, ...patch } : area));
	}

	function removeArea(id: string): void {
		areas = areas.filter((area) => area.id !== id);
		if (selectedId === id) selectedId = null;
	}

	function displayStart(area: HideArea): number {
		return area.start ?? 0;
	}

	function displayEnd(area: HideArea): number {
		return area.end ?? duration;
	}

	function formatAreaRange(area: HideArea): string {
		if (area.start === undefined && area.end === undefined)
			return m.video_editor_text_motion_whole_clip();
		return `${displayStart(area).toFixed(1)}-${displayEnd(area).toFixed(1)}s`;
	}

	async function exportAndDownload(): Promise<void> {
		if (areas.length === 0 || exporting) return;
		error = '';
		exporting = true;
		exportProgress = 0;
		abortController = new AbortController();
		const tempMediaId = `recorder-hide-${crypto.randomUUID()}`;
		let artifactDiscard: (() => Promise<void>) | undefined;
		try {
			const info = probedInfo ?? {
				width: Math.max(2, (videoWidth || 1280) & ~1),
				height: Math.max(2, (videoHeight || 720) & ~1),
				fps: 30,
				duration: Math.max(0.1, duration),
				hasAudio: false,
				format: 'mp4' as const,
				keepAudio: false
			};
			const fps = Math.max(1, info.fps);
			const totalFrames = Math.max(1, Math.round(info.duration * fps));
			const tracks = createDefaultTracks();
			const videoTrack = tracks.find((t) => t.kind === 'video') ?? tracks[0]!;
			const baseName = fileName.replace(/\.[^.]+$/, '') || 'recording';
			const project = createBlankProject(`${baseName}-hidden`);
			project.duration = info.duration;
			project.metadata = {
				width: info.width,
				height: info.height,
				fps,
				backgroundColor: '#000000'
			};
			project.timeline = {
				tracks,
				items: [
					{
						id: 'recording-clip',
						trackId: videoTrack.id,
						from: 0,
						durationInFrames: totalFrames,
						label: baseName,
						type: 'video',
						mediaId: tempMediaId,
						sourceStart: 0,
						sourceEnd: totalFrames,
						sourceDuration: totalFrames,
						sourceFps: fps,
						sourceWidth: info.width,
						sourceHeight: info.height,
						audioDetached: !info.keepAudio,
						hideAreas: areas.filter((area) => area.enabled !== false)
					}
				],
				transitions: [],
				markers: [],
				currentFrame: 0,
				zoomLevel: 1,
				scrollPosition: 0
			};

			const sourceFile = new File([blob], fileName, {
				type: blob.type || 'video/webm'
			});
			// SAFETY: resolveMediaBlob only invokes fileHandle.getFile() for handle-backed media.
			const fileHandle = {
				getFile: async () => sourceFile
			} as FileSystemFileHandle;
			const tempMedia: MediaMetadata = {
				id: tempMediaId,
				storageType: 'handle',
				fileHandle,
				fileName,
				fileSize: blob.size,
				mimeType: sourceFile.type,
				duration: info.duration,
				width: info.width,
				height: info.height,
				fps,
				codec: 'avc1',
				bitrate: 4_000_000,
				hasAudio: info.keepAudio,
				tags: ['video']
			};
			mediaPool.upsert(tempMedia, 'ready');

			const { renderMultiTrackVideoArtifact } = await import('../media/render-export.ts');
			const artifact = await renderMultiTrackVideoArtifact(project, {
				format: info.format,
				quality: 'high',
				width: info.width,
				height: info.height,
				copyPictures: false,
				signal: abortController.signal,
				onProgress: (p) => {
					exportProgress = p.progress;
				}
			});
			artifactDiscard = artifact.discard;
			const url = URL.createObjectURL(artifact.blob);
			const anchor = document.createElement('a');
			anchor.href = url;
			anchor.download = `${baseName}-hidden.${info.format}`;
			anchor.click();
			setTimeout(() => {
				URL.revokeObjectURL(url);
				void artifactDiscard?.();
			}, 15_000);
		} catch (cause) {
			void artifactDiscard?.();
			if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
				error = m.motion_error_export_failed();
			}
		} finally {
			mediaPool.remove(tempMediaId);
			exporting = false;
			abortController = null;
		}
	}

	onDestroy(() => {
		if (activePointer) resetDrawing();
		stopFrameLoop();
		abortController?.abort();
	});

	function onkeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && drawing) {
			resetDrawing();
			event.preventDefault();
			event.stopPropagation();
		}
	}
</script>

<svelte:window onkeydowncapture={onkeydown} onblur={resetDrawing} />

<div
	class="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-3"
	data-testid="recorder-hide-panel"
>
	<div bind:this={stageEl} class="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
		<!-- svelte-ignore a11y_media_has_caption -->
		<video
			bind:this={videoEl}
			src={videoUrl}
			controls
			playsinline
			class="absolute inset-0 size-full object-contain"
			onloadedmetadata={() => {
				if (videoEl) {
					if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
						duration = videoEl.duration;
					}
					videoWidth = videoEl.videoWidth;
					videoHeight = videoEl.videoHeight;
				}
				measureStage();
				paintPreview();
			}}
			onplay={startFrameLoop}
			onpause={() => {
				stopFrameLoop();
				if (videoEl) currentTime = videoEl.currentTime;
				paintPreview();
			}}
			onended={stopFrameLoop}
			ontimeupdate={() => {
				if (videoEl && videoEl.paused) {
					currentTime = videoEl.currentTime;
					paintPreview();
				}
			}}
			onseeked={() => {
				if (videoEl) currentTime = videoEl.currentTime;
				paintPreview();
			}}
		></video>
		<canvas
			bind:this={overlayCanvas}
			class="pointer-events-none absolute inset-0 size-full object-contain"
			aria-hidden="true"
		></canvas>
		{#if drawing}
			<!-- Native button for the full-stage drag overlay: shared Button sets fixed height and active scale(0.97), which shifts pointer coordinates during box drawing. -->
			<button
				type="button"
				class="absolute inset-0 z-20 size-full cursor-crosshair touch-none focus-visible:outline-2 focus-visible:outline-ring"
				aria-label={m.motion_hide_draw_hint()}
				onpointerdown={(event) => {
					event.stopPropagation();
					if (event.button !== 0 || activePointer) return;
					event.currentTarget.setPointerCapture(event.pointerId);
					activePointer = { id: event.pointerId, target: event.currentTarget };
					measureStage();
					const pt = pointerToUnit(event);
					startPt = pt;
					endPt = pt;
				}}
				onpointermove={(event) => {
					if (event.pointerId !== activePointer?.id) return;
					if (event.pointerType === 'mouse' && event.buttons === 0) return resetDrawing();
					endPt = pointerToUnit(event);
				}}
				onpointercancel={cancelPointer}
				onlostpointercapture={cancelPointer}
				onpointerup={(event) => {
					if (event.pointerId !== activePointer?.id || !startPt) return;
					addBox(
						draftBox ?? {
							x: clamp01(startPt.x - 0.1),
							y: clamp01(startPt.y - 0.1),
							width: 0.2,
							height: 0.2
						}
					);
				}}
				onclick={(event) => {
					if (event.detail === 0 && !activePointer)
						addBox({ x: 0.35, y: 0.35, width: 0.3, height: 0.3 });
				}}
			>
				{#if draftBox && draftStyle}
					<div
						class="pointer-events-none absolute border-2 border-primary bg-primary/15"
						style={draftStyle}
					></div>
				{/if}
			</button>
		{/if}
	</div>

	{#if audioWarning}
		<InlineNotice tone="warning" message={m.motion_hide_audio_drop_warning()} />
	{/if}
	{#if error}
		<InlineNotice tone="error" message={error} />
	{/if}

	<div class="flex flex-wrap items-center justify-between gap-2">
		<div class="flex flex-wrap gap-2">
			<Button
				size="sm"
				variant={drawing ? 'secondary' : 'outline'}
				disabled={exporting}
				onclick={() => {
					if (drawing) resetDrawing();
					else drawing = true;
				}}
			>
				{m.motion_follow_draw_box()}
			</Button>
			{#each areas as area, idx (area.id)}
				<Button
					size="sm"
					variant={activeArea?.id === area.id ? 'secondary' : 'ghost'}
					class="tabular-nums"
					onclick={() => {
						selectedId = area.id;
					}}
				>
					{m.motion_hide_area_label({ number: idx + 1 })} ({formatAreaRange(area)})
				</Button>
			{/each}
		</div>
		<div class="flex gap-2">
			<Button size="sm" variant="ghost" onclick={onclose}>{m.common_cancel()}</Button>
			<Button
				size="sm"
				disabled={areas.length === 0 || exporting}
				onclick={() => void exportAndDownload()}
			>
				{exporting
					? `${m.motion_hide_applying()} ${Math.round(exportProgress * 100)}%`
					: m.motion_hide_apply_download()}
			</Button>
		</div>
	</div>

	{#if drawing}
		<p class="text-xs text-muted-foreground">{m.motion_hide_draw_hint()}</p>
	{/if}

	{#if activeArea}
		{@const area = activeArea}
		<div class="grid min-w-0 gap-2 border-t pt-2 sm:grid-cols-2" data-density="editor">
			<SegmentedRow
				label={m.video_editor_gpu_param_mode()}
				value={area.mode}
				defaultValue="cover"
				options={[
					{ value: 'cover' as HideAreaMode, label: m.image_editor_cover() },
					{ value: 'blur' as HideAreaMode, label: m.common_blur() },
					{ value: 'pixelate' as HideAreaMode, label: m.video_editor_transition_preset_pixelate() }
				]}
				onchange={(mode) => patchArea(area.id, { mode })}
			/>
			<SegmentedRow
				label={m.image_editor_shape_kind()}
				value={area.shape ?? 'rectangle'}
				defaultValue="rectangle"
				options={[
					{ value: 'rectangle' as HideAreaShape, label: m.common_rectangle() },
					{ value: 'ellipse' as HideAreaShape, label: m.common_ellipse() }
				]}
				onchange={(shape) => patchArea(area.id, { shape })}
			/>
			{#if area.mode === 'cover'}
				<ColorRow
					label={m.image_editor_color()}
					value={area.color ?? '#000000'}
					defaultValue="#000000"
					oncommit={(color) => patchArea(area.id, { color })}
				/>
			{:else}
				<NumberControl
					label={m.common_strength()}
					value={area.strength ?? 0.65}
					defaultValue={0.65}
					min={0.2}
					max={1}
					step={0.05}
					displayScale={100}
					precision={0}
					unit="%"
					oncommit={(strength) => patchArea(area.id, { strength })}
				/>
			{/if}
			<div class="flex flex-wrap items-center gap-2">
				<NumberControl
					label={m.common_start()}
					value={displayStart(area)}
					min={0}
					max={Math.max(0, displayEnd(area) - 0.1)}
					step={0.1}
					unit="s"
					slider={false}
					oncommit={(start) => patchArea(area.id, { start })}
				/>
				<NumberControl
					label={m.common_end()}
					value={displayEnd(area)}
					min={Math.min(duration, displayStart(area) + 0.1)}
					max={duration}
					step={0.1}
					unit="s"
					slider={false}
					oncommit={(end) => patchArea(area.id, { end })}
				/>
				<Button
					size="sm"
					variant="ghost"
					onclick={() =>
						patchArea(area.id, {
							start: Math.round(Math.min(currentTime, displayEnd(area) - 0.1) * 100) / 100
						})}
				>
					{m.motion_hide_use_current()} ({m.common_start()})
				</Button>
				{#if area.start !== undefined || area.end !== undefined}
					<Button
						size="sm"
						variant="ghost"
						onclick={() => patchArea(area.id, { start: undefined, end: undefined })}
					>
						{m.video_editor_text_motion_whole_clip()}
					</Button>
				{/if}
				<Button size="sm" variant="ghost" onclick={() => removeArea(area.id)}>
					{m.common_remove()}
				</Button>
			</div>
		</div>
	{/if}
</div>
