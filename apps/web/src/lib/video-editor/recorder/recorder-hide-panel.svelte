<!--
	Recorder Hide-an-area editor: draw boxes over a finished recording, pick
	Blur / Pixelate / Cover and a time range, see live preview, and download
	a redacted copy locally.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ColorRow, NumberControl, SegmentedRow } from '#lib/components/editor-density/index.ts';
	import type { HideArea, HideAreaMode, HideAreaShape, NormalizedBox } from '../motion/types.ts';
	import { applyHideAreasToCanvas, resolveHideAreasAtTime } from '../motion/hide-render.ts';
	import { renderHiddenRecordingBlob } from './recorder-hide-export.ts';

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

	let videoEl = $state<HTMLVideoElement | null>(null);
	let overlayCanvas = $state<HTMLCanvasElement | null>(null);
	let duration = $state(10);
	let currentTime = $state(0);
	let areas = $state<HideArea[]>([]);
	let selectedId = $state<string | null>(null);
	let drawing = $state(false);
	let startPt = $state<{ x: number; y: number } | null>(null);
	let endPt = $state<{ x: number; y: number } | null>(null);
	let exporting = $state(false);
	let exportProgress = $state(0);
	let error = $state('');
	let abortController: AbortController | null = null;

	const activeArea = $derived(areas.find((a) => a.id === selectedId) ?? areas.at(-1));

	function clamp01(v: number): number {
		return Math.min(1, Math.max(0, v));
	}

	function pointerToUnit(event: PointerEvent & { currentTarget: HTMLElement }) {
		const rect = event.currentTarget.getBoundingClientRect();
		return {
			x: clamp01((event.clientX - rect.left) / Math.max(1, rect.width)),
			y: clamp01((event.clientY - rect.top) / Math.max(1, rect.height))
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

	function paintPreview(): void {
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
		const active = resolveHideAreasAtTime(areas, video.currentTime);
		if (active.length === 0) return;
		ctx.drawImage(video, 0, 0, w, h);
		applyHideAreasToCanvas(ctx, w, h, active);
	}

	$effect(() => {
		void areas;
		void currentTime;
		paintPreview();
	});

	function addBox(box: NormalizedBox): void {
		const start = Math.max(0, Math.min(duration, currentTime));
		const end = Math.max(start + 0.1, duration);
		const created: HideArea = {
			id: crypto.randomUUID(),
			mode: 'blur',
			shape: 'rectangle',
			strength: 0.65,
			color: '#000000',
			start: Math.round(start * 100) / 100,
			end: Math.round(end * 100) / 100,
			box,
			enabled: true
		};
		areas = [...areas, created];
		selectedId = created.id;
		drawing = false;
		startPt = null;
		endPt = null;
	}

	function patchArea(id: string, patch: Partial<HideArea>): void {
		areas = areas.map((area) => (area.id === id ? { ...area, ...patch } : area));
	}

	function removeArea(id: string): void {
		areas = areas.filter((area) => area.id !== id);
		if (selectedId === id) selectedId = null;
	}

	async function exportAndDownload(): Promise<void> {
		if (areas.length === 0 || exporting) return;
		error = '';
		exporting = true;
		exportProgress = 0;
		abortController = new AbortController();
		try {
			const result = await renderHiddenRecordingBlob(blob, areas, {
				signal: abortController.signal,
				onProgress: (p) => {
					exportProgress = p;
				}
			});
			const url = URL.createObjectURL(result.blob);
			const base = fileName.replace(/\.[^.]+$/, '');
			const anchor = document.createElement('a');
			anchor.href = url;
			anchor.download = `${base}-hidden.${result.extension}`;
			anchor.click();
			setTimeout(() => URL.revokeObjectURL(url), 10_000);
		} catch (cause) {
			if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
				error = m.demo_failed();
			}
		} finally {
			exporting = false;
			abortController = null;
		}
	}

	onDestroy(() => {
		abortController?.abort();
	});

	function onkeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && drawing) {
			drawing = false;
			startPt = null;
			endPt = null;
			event.preventDefault();
			event.stopPropagation();
		}
	}
</script>

<svelte:window onkeydowncapture={onkeydown} />

<div
	class="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-3"
	data-testid="recorder-hide-panel"
>
	<div class="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
		<!-- svelte-ignore a11y_media_has_caption -->
		<video
			bind:this={videoEl}
			src={videoUrl}
			controls
			playsinline
			class="absolute inset-0 size-full object-contain"
			onloadedmetadata={() => {
				if (videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
					duration = videoEl.duration;
				}
				paintPreview();
			}}
			ontimeupdate={() => {
				if (videoEl) currentTime = videoEl.currentTime;
				paintPreview();
			}}
			onseeked={paintPreview}
		></video>
		<canvas
			bind:this={overlayCanvas}
			class="pointer-events-none absolute inset-0 size-full object-contain"
			aria-hidden="true"
		></canvas>
		{#if drawing}
			<button
				type="button"
				class="absolute inset-0 z-20 size-full cursor-crosshair touch-none focus-visible:outline-2 focus-visible:outline-ring"
				aria-label={m.motion_hide_draw_hint()}
				onpointerdown={(event) => {
					event.stopPropagation();
					const pt = pointerToUnit(event);
					startPt = pt;
					endPt = pt;
				}}
				onpointermove={(event) => {
					if (!startPt) return;
					endPt = pointerToUnit(event);
				}}
				onpointerup={() => {
					if (!startPt) return;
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
					if (event.detail === 0) addBox({ x: 0.35, y: 0.35, width: 0.3, height: 0.3 });
				}}
			>
				{#if draftBox}
					<div
						class="pointer-events-none absolute border-2 border-primary bg-primary/15"
						style={`left:${draftBox.x * 100}%;top:${draftBox.y * 100}%;width:${draftBox.width * 100}%;height:${draftBox.height * 100}%`}
					></div>
				{/if}
			</button>
		{/if}
	</div>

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
					drawing = !drawing;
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
					{m.motion_hide_area_label({ number: idx + 1 })} ({area.start.toFixed(
						1
					)}-{area.end.toFixed(1)}s)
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
				defaultValue="blur"
				options={[
					{ value: 'blur' as HideAreaMode, label: m.common_blur() },
					{ value: 'pixelate' as HideAreaMode, label: m.video_editor_transition_preset_pixelate() },
					{ value: 'cover' as HideAreaMode, label: m.image_editor_cover() }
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
					value={area.start}
					min={0}
					max={Math.max(0, area.end - 0.1)}
					step={0.1}
					unit="s"
					slider={false}
					oncommit={(start) => patchArea(area.id, { start })}
				/>
				<NumberControl
					label={m.common_end()}
					value={area.end}
					min={Math.min(duration, area.start + 0.1)}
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
							start: Math.max(0, Math.min(currentTime, area.end - 0.1))
						})}
				>
					{m.motion_hide_use_current()} ({m.common_start()})
				</Button>
				<Button
					size="sm"
					variant="ghost"
					onclick={() =>
						patchArea(area.id, {
							end: Math.min(duration, Math.max(currentTime, area.start + 0.1))
						})}
				>
					{m.motion_hide_use_current()} ({m.common_end()})
				</Button>
				<Button size="sm" variant="ghost" onclick={() => removeArea(area.id)}>
					{m.common_remove()}
				</Button>
			</div>
		</div>
	{/if}
</div>
