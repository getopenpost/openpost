<!--
	Preview monitor overlay for drawing Follow / Hide boxes and showing the
	stabilization crop area guide. Supports pointer drag and keyboard commit/cancel.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '../../commands/registry.ts';
	import { editorSelection } from '../../editor-selection.svelte.ts';
	import { mediaDrawGeometry } from '../../media/render-geometry.ts';
	import { frameToSourceSeconds } from '../../media/render-plan.ts';
	import { motionSession } from '../../motion/motion-session.svelte.ts';
	import { stabilizationPlanForClip } from '../../motion/stabilize-math.ts';
	import type { NormalizedBox } from '../../motion/types.ts';
	import type { TimelineItem } from '../../project/types.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';

	let {
		item,
		width,
		height,
		frame
	}: { item: TimelineItem; width: number; height: number; frame: number } = $props();

	const mode = $derived(motionSession.boxMode);
	const isDrawing = $derived(mode !== null && mode.itemId === item.id);
	const showCrop = $derived(
		(motionSession.showCropGuide || motionSession.stabilizePreview?.itemId === item.id) &&
			item.stabilization?.enabled === true
	);

	const stabPlan = $derived.by(() => {
		if (!showCrop) return null;
		const preview =
			motionSession.stabilizePreview?.itemId === item.id
				? motionSession.stabilizePreview
				: undefined;
		return stabilizationPlanForClip(item, timelineStore.fps, preview);
	});

	let startPoint = $state<{ x: number; y: number } | null>(null);
	let currentPoint = $state<{ x: number; y: number } | null>(null);

	function clamp01(value: number): number {
		return Math.min(1, Math.max(0, value));
	}

	/** Map pointer client coordinates into normalized [0..1] source coordinates on `item`. */
	function clientToSourceUnit(event: PointerEvent & { currentTarget: HTMLElement }) {
		const rect = event.currentTarget.getBoundingClientRect();
		const canvasX = ((event.clientX - rect.left) * width) / Math.max(1, rect.width);
		const canvasY = ((event.clientY - rect.top) * height) / Math.max(1, rect.height);
		const srcW = Math.max(1, item.sourceWidth ?? width);
		const srcH = Math.max(1, item.sourceHeight ?? height);
		const geometry = mediaDrawGeometry(item, srcW, srcH, width, height);
		const transform = item.transform ?? {};
		const dx = canvasX - geometry.centerX;
		const dy = canvasY - geometry.centerY;
		const rad = -((transform.rotation ?? 0) * Math.PI) / 180;
		const cos = Math.cos(rad);
		const sin = Math.sin(rad);
		const sx = (transform.flipHorizontal ? -1 : 1) * (transform.scaleX ?? 1);
		const sy = (transform.flipVertical ? -1 : 1) * (transform.scaleY ?? 1);
		const localX = (dx * cos - dy * sin) / (Math.abs(sx) > 1e-4 ? sx : 1) + geometry.anchorX;
		const localY = (dx * sin + dy * cos) / (Math.abs(sy) > 1e-4 ? sy : 1) + geometry.anchorY;
		return {
			x: clamp01((localX - geometry.mediaRect.x) / Math.max(1, geometry.mediaRect.width)),
			y: clamp01((localY - geometry.mediaRect.y) / Math.max(1, geometry.mediaRect.height))
		};
	}

	const drawnBox = $derived.by<NormalizedBox | null>(() => {
		if (!startPoint || !currentPoint) return null;
		const x = Math.min(startPoint.x, currentPoint.x);
		const y = Math.min(startPoint.y, currentPoint.y);
		const bw = Math.abs(currentPoint.x - startPoint.x);
		const bh = Math.abs(currentPoint.y - startPoint.y);
		if (bw < 0.01 || bh < 0.01) return null;
		return { x, y, width: bw, height: bh };
	});

	/** Convert a normalized source box into preview SVG coordinates. */
	function sourceBoxToSvg(box: NormalizedBox) {
		const srcW = Math.max(1, item.sourceWidth ?? width);
		const srcH = Math.max(1, item.sourceHeight ?? height);
		const g = mediaDrawGeometry(item, srcW, srcH, width, height);
		const x = g.centerX - g.anchorX + g.mediaRect.x + box.x * g.mediaRect.width;
		const y = g.centerY - g.anchorY + g.mediaRect.y + box.y * g.mediaRect.height;
		return {
			x,
			y,
			width: box.width * g.mediaRect.width,
			height: box.height * g.mediaRect.height
		};
	}

	async function commitBox(box: NormalizedBox): Promise<void> {
		const activeMode = motionSession.boxMode;
		if (!activeMode || activeMode.itemId !== item.id) return;
		startPoint = null;
		currentPoint = null;

		if (activeMode.kind === 'follow') {
			motionSession.drawnFollowBox = {
				itemId: item.id,
				box,
				anchorFrame: frame
			};
			motionSession.boxMode = null;
			return;
		}

		// Leaving the mode takes this overlay's clip away, so keep what the command needs first.
		const itemId = item.id;
		const existing = activeMode.hideAreaId
			? item.hideAreas?.find((a) => a.id === activeMode.hideAreaId)
			: undefined;
		const areaId = existing?.id ?? crypto.randomUUID();
		const anchorTime = frameToSourceSeconds(item, frame, timelineStore.fps);
		motionSession.boxMode = null;
		const result = await editorCommands.invoke('clip.hide', {
			itemId,
			areas: [
				{
					id: areaId,
					label: existing?.label,
					mode: existing?.mode ?? activeMode.mode ?? 'blur',
					shape: existing?.shape ?? activeMode.shape ?? 'rectangle',
					strength: existing?.strength ?? 0.65,
					color: existing?.color ?? '#000000',
					box,
					start: existing?.start,
					end: existing?.end,
					follow: existing?.follow ?? activeMode.follow ?? false,
					anchorTime: activeMode.resumeFromTime ?? anchorTime,
					enabled: true
				}
			]
		});
		// The area just drawn is what Delete should take, not the clip under it.
		if (result.ok && editorSelection.itemId === itemId) editorSelection.partId = areaId;
	}

	function onkeydown(event: KeyboardEvent): void {
		if (!isDrawing) return;
		if (event.key === 'Escape') {
			startPoint = null;
			currentPoint = null;
			motionSession.boxMode = null;
			event.preventDefault();
			event.stopPropagation();
		}
	}

	const cropGuideRect = $derived.by(() => {
		if (!stabPlan || stabPlan.maxScale <= 1.001) return null;
		const share = 1 / stabPlan.maxScale;
		const pad = (1 - share) * 0.5;
		return sourceBoxToSvg({ x: pad, y: pad, width: share, height: share });
	});
</script>

<svelte:window onkeydowncapture={onkeydown} />

{#if cropGuideRect && !isDrawing}
	<svg
		viewBox={`0 0 ${width} ${height}`}
		class="pointer-events-none absolute inset-0 z-40 size-full"
		aria-hidden="true"
		data-testid="stabilize-crop-guide"
	>
		<rect
			x={cropGuideRect.x}
			y={cropGuideRect.y}
			width={cropGuideRect.width}
			height={cropGuideRect.height}
			fill="none"
			stroke="var(--canvas-selection)"
			stroke-width="1.5"
			stroke-dasharray="6 4"
			vector-effect="non-scaling-stroke"
		/>
	</svg>
{/if}

{#if isDrawing}
	{@const previewBox =
		drawnBox ??
		(motionSession.drawnFollowBox?.itemId === item.id ? motionSession.drawnFollowBox.box : null)}
	{@const svgRect = previewBox ? sourceBoxToSvg(previewBox) : null}
	<button
		type="button"
		class="absolute inset-0 z-50 size-full cursor-crosshair touch-none focus-visible:outline-2 focus-visible:outline-ring"
		aria-label={mode?.kind === 'hide' ? m.motion_hide_draw_hint() : m.motion_follow_draw_hint()}
		data-testid="motion-box-overlay"
		onpointerdown={(event) => {
			event.stopPropagation();
			try {
				event.currentTarget.setPointerCapture(event.pointerId);
			} catch {
				// Synthetic pointer events may not be capturable.
			}
			const pt = clientToSourceUnit(event);
			startPoint = pt;
			currentPoint = pt;
		}}
		onpointermove={(event) => {
			if (!startPoint) return;
			currentPoint = clientToSourceUnit(event);
		}}
		onpointerup={(event) => {
			if (event.button !== 0 || !startPoint) return;
			currentPoint = clientToSourceUnit(event);
			const box = drawnBox ?? {
				x: clamp01(startPoint.x - 0.1),
				y: clamp01(startPoint.y - 0.1),
				width: 0.2,
				height: 0.2
			};
			void commitBox(box);
		}}
		onpointercancel={() => {
			startPoint = null;
			currentPoint = null;
		}}
		onclick={(event) => {
			// Keyboard activation commits a centered default box so keyboard users can draw.
			if (event.detail === 0) {
				void commitBox({ x: 0.35, y: 0.35, width: 0.3, height: 0.3 });
			}
		}}
	>
		{#if svgRect}
			<svg
				viewBox={`0 0 ${width} ${height}`}
				class="pointer-events-none size-full"
				aria-hidden="true"
			>
				<rect
					x={svgRect.x}
					y={svgRect.y}
					width={svgRect.width}
					height={svgRect.height}
					fill="var(--canvas-selection)"
					fill-opacity="0.16"
					stroke="var(--canvas-selection)"
					stroke-width="2"
					vector-effect="non-scaling-stroke"
				/>
			</svg>
		{/if}
	</button>
{/if}
