<script module lang="ts">
	export type OpenedStep = { id: string; animate: boolean };
</script>

<script lang="ts">
	import { useNodesInitialized, useSvelteFlow, useViewportInitialized } from '@xyflow/svelte';
	import { reducedMotion } from '@openpost/ui/motion';
	import { untrack } from 'svelte';
	let {
		id,
		canvas,
		covered = 0,
		opened,
		onreveal
	}: {
		id: string;
		canvas: HTMLDivElement | undefined;
		covered?: number;
		opened?: OpenedStep;
		onreveal: (id: string) => void;
	} = $props();
	const flow = useSvelteFlow();
	const nodesReady = useNodesInitialized();
	const viewportReady = useViewportInitialized();
	const VIEW_PADDING = 16;

	/** The part of the canvas that no panel covers. The panel sits at the page's inline end. */
	function visibleBounds(element: HTMLElement) {
		const { left, top, width, height } = element.getBoundingClientRect();
		const free = Math.max(0, width - covered);
		const atLeft = document.documentElement.dir === 'rtl' ? width - free : 0;
		return new DOMRect(left + atLeft, top, free, height);
	}
	function stepRectangles(element: HTMLElement, target: string) {
		const node = element.querySelector<HTMLElement>(
			`.svelte-flow__node[data-id="${CSS.escape(target)}"]`
		);
		return node
			? [node, ...node.querySelectorAll('button')].map((control) => control.getBoundingClientRect())
			: [];
	}

	// Opening settings only slides the step sideways, and only when the panel would hide it.
	$effect(() => {
		const step = opened;
		const element = canvas;
		if (!step || !element || !covered || !nodesReady.current || !viewportReady.current) return;
		untrack(() => {
			const rectangles = stepRectangles(element, step.id);
			const bounds = visibleBounds(element);
			if (!rectangles.length || !bounds.width) return;
			const left = Math.min(...rectangles.map((rect) => rect.left));
			const right = Math.max(...rectangles.map((rect) => rect.right));
			const past = right - (bounds.right - VIEW_PADDING);
			const before = bounds.left + VIEW_PADDING - left;
			const shift =
				document.documentElement.dir === 'rtl' ? Math.max(0, before) : -Math.max(0, past);
			if (!shift) return;
			const viewport = flow.getViewport();
			void flow.setViewport(
				{ ...viewport, x: viewport.x + shift },
				{ duration: step.animate && !reducedMotion() ? 220 : 0 }
			);
		});
	});

	$effect(() => {
		const target = id;
		const element = canvas;
		if (!target || !element || !nodesReady.current || !viewportReady.current) return;
		untrack(() => {
			const rectangles = stepRectangles(element, target);
			if (!rectangles.length) return;
			const left = Math.min(...rectangles.map((rect) => rect.left));
			const top = Math.min(...rectangles.map((rect) => rect.top));
			const right = Math.max(...rectangles.map((rect) => rect.right));
			const bottom = Math.max(...rectangles.map((rect) => rect.bottom));
			const origin = element.getBoundingClientRect();
			const bounds = visibleBounds(element);
			if (right <= left || bottom <= top || !bounds.width || !bounds.height) return;
			onreveal(target);
			if (
				left >= bounds.left + VIEW_PADDING &&
				right <= bounds.right - VIEW_PADDING &&
				top >= bounds.top + VIEW_PADDING &&
				bottom <= bounds.bottom - VIEW_PADDING
			)
				return;
			const viewport = flow.getViewport();
			const zoom = Math.min(
				viewport.zoom,
				(viewport.zoom * (bounds.width - VIEW_PADDING * 2)) / (right - left),
				(viewport.zoom * (bounds.height - VIEW_PADDING * 2)) / (bottom - top)
			);
			const centerX = ((left + right) / 2 - origin.left - viewport.x) / viewport.zoom;
			const centerY = ((top + bottom) / 2 - origin.top - viewport.y) / viewport.zoom;
			void flow.setViewport({
				x: bounds.left - origin.left + bounds.width / 2 - centerX * zoom,
				y: bounds.top - origin.top + bounds.height / 2 - centerY * zoom,
				zoom
			});
		});
	});
</script>
