<script lang="ts">
	import { onMount } from 'svelte';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		drawCpuScope,
		type ColorScope,
		type ScopeChannel
	} from '#lib/video-editor/effects/scope-cpu-renderer.ts';
	import { ScopeRenderer } from '#lib/video-editor/effects/gpu-scopes/scope-renderer.ts';
	import { createDelayedVisibility } from '#lib/query/presentation.svelte.ts';
	import { readScopeImage, type ScopeSample } from '#lib/editor-color-grade/scopes.ts';
	import {
		SCOPE_CAPTURE_INTERVAL_PAUSED_MS,
		SCOPE_SETUP_TIMEOUT_MS
	} from '#lib/editor-color-grade/scopes.ts';
	import ColorScopeOverlay from '#lib/video-editor/components/color-scope-overlay.svelte';
	import {
		EDITOR_COLOR_SCOPE_OPTIONS,
		type EditorColorScope
	} from '#lib/editor-color-grade/controls.ts';

	type ScopeViewMode = ScopeChannel;
	type ScopeLayout = 'single' | 'grid';
	/** One switch for the scope and the four-up layout. */
	type ScopeChoice = ColorScope | 'all';

	const VIEW_MODE_NUMBER = {
		rgb: 0,
		r: 1,
		g: 2,
		b: 3,
		luma: 4
	} as const satisfies Readonly<Record<ScopeViewMode, number>>;
	const SCOPE_STORAGE_KEY = 'timeline:scopes:stackLayout';
	const SCOPE_LAYOUT_STORAGE_KEY = 'timeline:scopes:layout';
	const SCOPE_OPTIONS: readonly EditorColorScope[] = EDITOR_COLOR_SCOPE_OPTIONS;
	interface ScopeCanvasSize {
		width: number;
		height: number;
	}
	const VIEW_MODES: ReadonlyArray<{
		value: ScopeViewMode;
		label: string;
		color: string;
	}> = [
		{ value: 'rgb', label: 'RGB', color: '#aaa29a' },
		{ value: 'r', label: 'R', color: '#ff6666' },
		{ value: 'g', label: 'G', color: '#66cc66' },
		{ value: 'b', label: 'B', color: '#6688ff' },
		{ value: 'luma', label: 'Y', color: '#ccccaa' }
	];

	let {
		itemId,
		sample = null,
		embedded = false,
		ongpureadychange
	}: {
		itemId: string | null;
		sample?: ScopeSample | null;
		embedded?: boolean;
		/** Tells the sample producer whether WebGPU renders the samples (no CPU readback needed). */
		ongpureadychange?: (ready: boolean) => void;
	} = $props();
	let gpuCanvas = $state<HTMLCanvasElement | null>(null);
	let cpuCanvas = $state<HTMLCanvasElement | null>(null);
	let gridCanvases = $state<Array<HTMLCanvasElement | null>>(SCOPE_OPTIONS.map(() => null));
	let renderer = $state.raw<ScopeRenderer | null>(null);
	let gpuReady = $state(false);
	let gpuFailure = $state('');
	let canvasRevision = $state(0);
	let scope = $state<ColorScope>('parade');
	let viewMode = $state<ScopeViewMode>('rgb');
	let layout = $state<ScopeLayout>('single');
	let scopeStorageReady = $state(false);
	let cpuRenderRevision = $state(0);
	let lastCpuRenderAt = 0;
	let cpuRenderTimer: ReturnType<typeof setTimeout> | null = null;

	function clearCpuRenderTimer(): void {
		if (cpuRenderTimer !== null) {
			clearTimeout(cpuRenderTimer);
			cpuRenderTimer = null;
		}
	}
	const active = $derived(sample?.itemId === itemId ? sample : null);
	// Say why the scopes are empty instead of showing a blank trace.
	const waiting = createDelayedVisibility(() => !active, 1500);
	const emptyReason = $derived(
		active || !waiting.current
			? null
			: itemId
				? m.video_editor_scope_waiting()
				: m.video_editor_scope_select_clip()
	);
	const showViewModes = $derived(
		layout === 'single' && (scope === 'histogram' || scope === 'waveform')
	);
	const choice = $derived<ScopeChoice>(layout === 'grid' ? 'all' : scope);
	const scopeChoices = $derived([
		{ value: 'waveform' as const, label: m.video_editor_scope_short_waveform() },
		{ value: 'parade' as const, label: m.video_editor_scope_short_parade() },
		{ value: 'vectorscope' as const, label: m.video_editor_scope_short_vectorscope() },
		{ value: 'histogram' as const, label: m.video_editor_scope_histogram() },
		{ value: 'all' as const, label: m.video_editor_scope_short_all() }
	]);

	function choose(next: ScopeChoice): void {
		if (next === 'all') {
			layout = 'grid';
			return;
		}
		layout = 'single';
		scope = next;
	}
	function isColorScope(value: string | null): value is ColorScope {
		return value !== null && SCOPE_OPTIONS.some((candidate) => candidate === value);
	}

	function setGpuReady(ready: boolean): void {
		gpuReady = ready;
		ongpureadychange?.(ready);
	}

	onMount(() => {
		try {
			const saved = localStorage.getItem(SCOPE_STORAGE_KEY);
			if (isColorScope(saved)) scope = saved;
			if (localStorage.getItem(SCOPE_LAYOUT_STORAGE_KEY) === 'grid') layout = 'grid';
		} catch {
			// Storage is optional; RGB Parade remains the source-defined default.
		}
		scopeStorageReady = true;
		if (!itemId) return;
		let disposed = false;
		let created: ScopeRenderer | null = null;
		let setupTimedOut = false;
		const setupTimer = setTimeout(() => {
			if (created || disposed) return;
			setupTimedOut = true;
			gpuFailure = 'WebGPU scope setup timed out; using CPU scopes';
		}, SCOPE_SETUP_TIMEOUT_MS);
		void ScopeRenderer.create((message) => {
			const lostRenderer = renderer;
			if (disposed || !created || lostRenderer !== created) return;
			gpuFailure = message;
			lostRenderer.destroy();
			renderer = null;
			setGpuReady(false);
		}).then((nextRenderer) => {
			clearTimeout(setupTimer);
			if (setupTimedOut) {
				nextRenderer?.destroy();
				return;
			}
			created = nextRenderer;
			if (disposed) {
				nextRenderer?.destroy();
				return;
			}
			if (nextRenderer && !nextRenderer.available) {
				nextRenderer.destroy();
				gpuFailure = 'WebGPU device was lost during scope setup';
				return;
			}
			renderer = nextRenderer;
			setGpuReady(nextRenderer?.available === true);
		});
		return () => {
			disposed = true;
			clearTimeout(setupTimer);
			clearCpuRenderTimer();
			created?.destroy();
			renderer = null;
			ongpureadychange?.(false);
		};
	});

	$effect(() => {
		if (!scopeStorageReady) return;
		try {
			localStorage.setItem(SCOPE_STORAGE_KEY, scope);
			localStorage.setItem(SCOPE_LAYOUT_STORAGE_KEY, layout);
		} catch {
			// The selected scope still works for this session when storage is unavailable.
		}
	});

	$effect(() => {
		const canvases =
			layout === 'grid'
				? gridCanvases.filter((canvas): canvas is HTMLCanvasElement => Boolean(canvas))
				: [gpuReady ? gpuCanvas : cpuCanvas].filter((canvas): canvas is HTMLCanvasElement =>
						Boolean(canvas)
					);
		if (canvases.length === 0 || !globalThis.ResizeObserver) return;
		// The observer watches the canvases it re-renders: only bump the revision
		// when a canvas size actually changed, coalesced into one frame, or the
		// redraw loop re-notifies itself (ResizeObserver loop).
		const lastSizes = new Map<Element, string>();
		let scopeFrame = 0;
		const observer = new globalThis.ResizeObserver((entries) => {
			if (scopeFrame) return;
			scopeFrame = requestAnimationFrame(() => {
				scopeFrame = 0;
				let changed = false;
				for (const entry of entries) {
					const size = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
					if (lastSizes.get(entry.target) !== size) {
						lastSizes.set(entry.target, size);
						changed = true;
					}
				}
				if (changed) canvasRevision++;
			});
		});
		for (const canvas of canvases) observer.observe(canvas);
		return () => {
			cancelAnimationFrame(scopeFrame);
			observer.disconnect();
		};
	});

	$effect(() => {
		void canvasRevision;
		void cpuRenderRevision;
		if (!active) {
			clearCpuCanvas(cpuCanvas);
			if (!gpuReady) {
				for (const canvas of gridCanvases) clearCpuCanvas(canvas);
			}
			clearCpuRenderTimer();
			return;
		}
		const sample = active;
		const selectedScope = scope;
		const selectedViewMode = viewMode;
		const selectedLayout = layout;
		const cpuPath = !gpuReady || !renderer;
		if (cpuPath) {
			// CPU draws stay at FreeCut's 220ms cadence even when samples arrive
			// faster (scrub storms); the pending render fires for the latest sample.
			const wait = SCOPE_CAPTURE_INTERVAL_PAUSED_MS - (performance.now() - lastCpuRenderAt);
			if (wait > 0) {
				clearCpuRenderTimer();
				cpuRenderTimer = setTimeout(() => {
					cpuRenderTimer = null;
					cpuRenderRevision++;
				}, wait);
				return () => clearCpuRenderTimer();
			}
		}
		const frame = requestAnimationFrame(() => {
			if (selectedLayout === 'grid') renderScopeGrid(sample);
			else renderSample(sample, selectedScope, selectedViewMode);
			if (cpuPath) lastCpuRenderAt = performance.now();
		});
		return () => {
			cancelAnimationFrame(frame);
			clearCpuRenderTimer();
		};
	});

	function renderSample(
		sample: ScopeSample,
		selectedScope: ColorScope,
		selectedViewMode: ScopeViewMode
	): void {
		if (renderer && gpuReady && gpuCanvas) {
			try {
				ensureCanvasSize(gpuCanvas, selectedScope);
				const context = renderer.configureCanvas(gpuCanvas);
				if (!context) throw new Error('WebGPU canvas context is unavailable');
				if (sample.source) renderer.uploadFromCanvas(sample.source);
				else {
					const image = readScopeImage(sample);
					if (!image) return;
					renderer.uploadFrame(image);
				}
				if (selectedScope === 'histogram') {
					renderer.renderHistogram(context, VIEW_MODE_NUMBER[selectedViewMode]);
				} else if (selectedScope === 'vectorscope') {
					renderer.renderVectorscope(context);
				} else {
					renderer.renderWaveforms([
						{
							ctx: context,
							mode: selectedScope === 'parade' ? 5 : VIEW_MODE_NUMBER[selectedViewMode]
						}
					]);
				}
				return;
			} catch (error) {
				gpuFailure = error instanceof Error ? error.message : 'WebGPU scope rendering failed';
				renderer.destroy();
				renderer = null;
				setGpuReady(false);
			}
		}
		const image = readScopeImage(sample);
		if (!image || !cpuCanvas) return;
		ensureCanvasSize(cpuCanvas, selectedScope);
		const context = cpuCanvas.getContext('2d');
		if (!context) return;
		drawCpuScope(context, image, selectedScope, cpuCanvas.width, cpuCanvas.height, {
			guideOwner: 'external',
			channel: selectedViewMode
		});
	}

	function registerGridCanvas(node: HTMLCanvasElement, index: number) {
		gridCanvases[index] = node;
		canvasRevision++;
		return {
			destroy: () => {
				if (gridCanvases[index] === node) gridCanvases[index] = null;
			}
		};
	}

	function renderScopeGrid(sample: ScopeSample): void {
		if (renderer && gpuReady) {
			try {
				const contexts = SCOPE_OPTIONS.map((selectedScope, index) => {
					const canvas = gridCanvases[index];
					if (!canvas) return null;
					ensureCanvasSize(canvas, selectedScope);
					return renderer?.configureCanvas(canvas) ?? null;
				});
				if (contexts.some((context) => !context)) {
					throw new Error('WebGPU grid canvas context is unavailable');
				}
				if (sample.source) renderer.uploadFromCanvas(sample.source);
				else {
					const image = readScopeImage(sample);
					if (!image) return;
					renderer.uploadFrame(image);
				}
				const waveform = contexts[0];
				const parade = contexts[1];
				const vectorscope = contexts[2];
				const histogram = contexts[3];
				if (waveform && parade) {
					renderer.renderWaveforms([
						{ ctx: waveform, mode: VIEW_MODE_NUMBER.rgb },
						{ ctx: parade, mode: 5 }
					]);
				}
				if (vectorscope) renderer.renderVectorscope(vectorscope);
				if (histogram) renderer.renderHistogram(histogram, VIEW_MODE_NUMBER.rgb);
				return;
			} catch (error) {
				gpuFailure = error instanceof Error ? error.message : 'WebGPU scope rendering failed';
				renderer.destroy();
				renderer = null;
				setGpuReady(false);
			}
		}
		const image = readScopeImage(sample);
		if (!image) return;
		for (const [index, selectedScope] of SCOPE_OPTIONS.entries()) {
			const canvas = gridCanvases[index];
			if (!canvas) continue;
			ensureCanvasSize(canvas, selectedScope);
			const context = canvas.getContext('2d');
			if (context) {
				drawCpuScope(context, image, selectedScope, canvas.width, canvas.height, {
					guideOwner: 'external'
				});
			}
		}
	}

	function scopeCanvasSize(selectedScope: ColorScope): ScopeCanvasSize {
		if (selectedScope === 'vectorscope') return { width: 512, height: 512 };
		if (selectedScope === 'parade') return { width: 512, height: 154 };
		return { width: 512, height: 256 };
	}

	function ensureCanvasSize(canvas: HTMLCanvasElement, selectedScope: ColorScope): void {
		const fallback = scopeCanvasSize(selectedScope);
		const bounds = canvas.getBoundingClientRect();
		const ratio = Math.min(2, window.devicePixelRatio || 1);
		const cssWidth = Math.max(2, Math.round(bounds.width || fallback.width / ratio));
		const cssHeight = Math.max(2, Math.round(bounds.height || fallback.height / ratio));
		if (selectedScope === 'vectorscope') {
			const size = Math.min(512, Math.round(Math.min(cssWidth, cssHeight) * ratio));
			if (canvas.width !== size) canvas.width = size;
			if (canvas.height !== size) canvas.height = size;
			return;
		}
		const width = Math.min(1024, Math.round(cssWidth * ratio));
		const height = Math.min(512, Math.round(cssHeight * ratio));
		if (canvas.width !== width) canvas.width = width;
		if (canvas.height !== height) canvas.height = height;
	}

	function clearCpuCanvas(canvas: HTMLCanvasElement | null): void {
		if (!canvas) return;
		const context = canvas.getContext('2d');
		if (!context) return;
		context.fillStyle = '#0a0a0a';
		context.fillRect(0, 0, canvas.width, canvas.height);
	}

	function canvasClass(selectedScope: ColorScope): string {
		if (selectedScope === 'vectorscope') return 'mx-auto aspect-square size-full max-h-72 max-w-72';
		if (selectedScope === 'parade') return 'aspect-[10/3] w-full';
		return 'aspect-[2/1] w-full';
	}

	function scopeLabel(selectedScope: ColorScope): string {
		if (selectedScope === 'histogram') return m.video_editor_scope_histogram();
		if (selectedScope === 'waveform') return m.video_editor_scope_waveform();
		if (selectedScope === 'parade') return m.video_editor_scope_parade();
		return m.video_editor_scope_vectorscope();
	}
</script>

<section
	class="flex min-h-0 flex-col bg-[var(--video-editor-panel)] text-[var(--video-editor-text)] {embedded
		? 'h-full p-2'
		: 'mt-2 border-t border-[var(--video-editor-border)] pt-2'}"
	data-scope-backend={gpuReady ? 'webgpu' : 'cpu'}
	data-scope-error={gpuFailure || undefined}
	data-scope-sample-ready={active ? 'true' : 'false'}
>
	<div class="mb-1.5 flex items-center gap-2">
		<SegmentedControl
			label={m.video_editor_scope_live()}
			value={choice}
			options={scopeChoices}
			onchange={choose}
		/>
	</div>

	{#snippet viewModes()}
		<div
			class="mt-1.5 flex items-center justify-end gap-0.5"
			role="group"
			aria-label={m.video_editor_scope_live()}
		>
			{#each VIEW_MODES as option (option.value)}
				<button
					type="button"
					class="scope-mode {viewMode === option.value ? 'scope-mode-active' : ''}"
					style:--scope-mode-color={option.color}
					aria-pressed={viewMode === option.value}
					onclick={() => (viewMode = option.value)}
				>
					{option.label}
				</button>
			{/each}
		</div>
	{/snippet}

	{#if layout === 'grid'}
		<div class="relative grid min-h-0 flex-1 grid-cols-2 gap-1" data-editor-protected="scopes">
			{#key gpuReady}
				{#each SCOPE_OPTIONS as gridScope, index (gridScope)}
					<div class="relative min-h-24 overflow-hidden rounded border border-white/10 bg-black/80">
						<canvas
							use:registerGridCanvas={index}
							data-color-scope-canvas={gridScope}
							class="size-full object-contain"
							aria-label={`${m.video_editor_scope_live()}: ${scopeLabel(gridScope)}`}
						></canvas>
						<ColorScopeOverlay scope={gridScope} />
					</div>
				{/each}
			{/key}
			{#if emptyReason}
				<p
					class="absolute inset-0 grid place-items-center p-3 text-center text-xs text-white/70"
					data-scope-empty
				>
					{emptyReason}
				</p>
			{/if}
		</div>
	{:else}
		<div
			class="relative min-h-0 overflow-hidden rounded border border-white/10 bg-black/80 {embedded
				? 'flex-1'
				: ''} {canvasClass(scope)}"
			data-editor-protected="scopes"
		>
			{#if gpuReady}
				<canvas
					bind:this={gpuCanvas}
					data-color-scope-canvas
					class="size-full object-contain"
					aria-label={m.video_editor_scope_live()}
				></canvas>
			{:else}
				<canvas
					bind:this={cpuCanvas}
					data-color-scope-canvas
					class="size-full object-contain"
					aria-label={m.video_editor_scope_live()}
				></canvas>
			{/if}
			<ColorScopeOverlay {scope} />
			{#if emptyReason}
				<p
					class="absolute inset-0 grid place-items-center p-3 text-center text-xs text-white/70"
					data-scope-empty
				>
					{emptyReason}
				</p>
			{/if}
		</div>
		{#if showViewModes}{@render viewModes()}{/if}
	{/if}
</section>

<style>
	.scope-mode {
		height: 1.5rem;
		min-width: 1.5rem;
		border-radius: 0.25rem;
		padding-inline: 0.25rem;
		font-size: 12px;
		font-weight: 600;
		color: var(--video-editor-muted);
	}

	.scope-mode:hover,
	.scope-mode:focus-visible {
		background: var(--video-editor-control-hover);
		color: var(--video-editor-text);
	}

	.scope-mode:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}

	.scope-mode-active {
		border-bottom: 1.5px solid var(--scope-mode-color);
		background: color-mix(in oklch, var(--scope-mode-color) 18%, transparent);
		color: var(--video-editor-text);
	}

	@media (pointer: coarse) {
		.scope-mode {
			min-width: 2.75rem;
			height: 2.75rem;
		}
	}
</style>
