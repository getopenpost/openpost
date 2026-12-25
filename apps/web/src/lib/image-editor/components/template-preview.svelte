<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { OpenPostFabricAdapter } from '../fabric-adapter';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import {
		cachedImageEditorPreview,
		queueImageEditorPreview,
		retainedImageEditorPreview,
		retainImageEditorPreview
	} from '../preview-queue';
	import { imageEditorPageDimensions } from '../page-dimensions';
	import type { ImageEditorDocument, ImageEditorPage } from '../types';

	let {
		document,
		class: className = '',
		label,
		page: explicitPage,
		compact = false,
		deferUpdates = false,
		cached = false,
		retainKey = '',
		dimensionKey: explicitDimensionKey
	}: {
		document: ImageEditorDocument;
		class?: string;
		label?: string;
		page?: ImageEditorPage;
		compact?: boolean;
		deferUpdates?: boolean;
		cached?: boolean;
		/** Stable identity, such as a page ID, whose last preview shows while a new one renders. */
		retainKey?: string;
		dimensionKey?: string;
	} = $props();

	let page = $derived(explicitPage ?? document.pages[0]);
	let pageSize = $derived(
		page
			? imageEditorPageDimensions(document, page)
			: { width: document.width_px, height: document.height_px }
	);
	let dimensionKey = $derived(explicitDimensionKey ?? `${pageSize.width}:${pageSize.height}`);
	let adapter = $state.raw<OpenPostFabricAdapter | null>(null);
	let renderError = $state(false);
	function retainedURL(): string {
		if (!cached || !retainKey) return '';
		const blob = retainedImageEditorPreview(`${retainKey}:${dimensionKey}`);
		return blob ? URL.createObjectURL(blob) : '';
	}
	let imageURL = $state(retainedURL());
	let visible = $state(false);
	let lastRenderedPage: ImageEditorPage | null = null;
	let lastRenderedDimensionKey = '';
	const previewKey = Symbol('image-preview');

	function observePreview(node: HTMLElement): () => void {
		if (!cached) return () => undefined;
		if (!('IntersectionObserver' in globalThis)) {
			visible = true;
			return () => (visible = false);
		}
		const observer = new IntersectionObserver((entries) => {
			visible = Boolean(entries[0]?.isIntersecting);
		});
		observer.observe(node);
		return () => {
			observer.disconnect();
			visible = false;
		};
	}

	onDestroy(() => {
		if (imageURL) URL.revokeObjectURL(imageURL);
	});

	function attachPreview(canvas: HTMLCanvasElement): () => void {
		let disposed = false;
		const currentPage = page;
		if (!currentPage) return () => undefined;
		const renderScale = Math.min(1, 512 / Math.max(pageSize.width, pageSize.height));
		const next = new OpenPostFabricAdapter({
			canvas,
			document,
			page: currentPage,
			readOnly: true,
			staticCanvas: true,
			renderScale
		});
		adapter = next;
		renderError = false;
		void next
			.mount()
			.then(() => {
				if (!disposed && page) return next.sync(document, page);
			})
			.catch(() => {
				if (!disposed) renderError = true;
			});
		return () => {
			disposed = true;
			if (adapter === next) adapter = null;
			next.dispose();
		};
	}

	$effect(() => {
		const nextPage = page;
		const currentAdapter = adapter;
		if (cached || !currentAdapter || !nextPage || deferUpdates) return;
		const nextDocument = untrack(() => document);
		renderError = false;
		void currentAdapter.sync(nextDocument, nextPage).catch(() => {
			if (adapter === currentAdapter) renderError = true;
		});
	});

	const ACTIVE_PREVIEW_DEBOUNCE_MS = 160;

	$effect(() => {
		const nextPage = page;
		const nextDimensionKey = dimensionKey;
		if (!cached || !visible || deferUpdates || !nextPage) return;
		if (imageURL && lastRenderedPage === nextPage && lastRenderedDimensionKey === nextDimensionKey)
			return;
		const nextDocument = untrack(() => document);
		const controller = new AbortController();
		renderError = false;
		const applyBlob = (blob: Blob) => {
			if (controller.signal.aborted) return;
			const previousURL = imageURL;
			imageURL = URL.createObjectURL(blob);
			if (retainKey) retainImageEditorPreview(`${retainKey}:${nextDimensionKey}`, blob);
			lastRenderedPage = nextPage;
			lastRenderedDimensionKey = nextDimensionKey;
			if (previousURL) URL.revokeObjectURL(previousURL);
		};
		const cachedBlob = cachedImageEditorPreview(nextDocument, nextPage);
		if (cachedBlob) {
			applyBlob(cachedBlob);
			return () => controller.abort();
		}
		const run = () => {
			void queueImageEditorPreview(nextDocument, nextPage, controller.signal, previewKey)
				.then(applyBlob)
				.catch((cause: unknown) => {
					if (
						!controller.signal.aborted &&
						!(cause instanceof DOMException && cause.name === 'AbortError')
					)
						renderError = true;
				});
		};
		// First thumbnail draws immediately; subsequent edits on an already-painted thumbnail
		// debounce so rapid typing and slider drags do not contend with canvas frames.
		const hasPaintedCurrentThumbnail = Boolean(imageURL && lastRenderedPage);
		if (!hasPaintedCurrentThumbnail) {
			run();
			return () => controller.abort();
		}
		const timer = setTimeout(run, ACTIVE_PREVIEW_DEBOUNCE_MS);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});
</script>

<div
	class="[container-type:size] flex size-full items-center justify-center overflow-hidden bg-[var(--canvas-pasteboard)] {compact
		? 'p-0.5'
		: 'p-3'} {className}"
>
	{#if page}
		<div
			{@attach observePreview}
			class="template-preview-frame relative shrink-0 overflow-hidden shadow-sm"
			class:pasteboard-checker={!cached || imageURL}
			role="img"
			aria-label={label || document.title}
			style:aspect-ratio={`${pageSize.width} / ${pageSize.height}`}
			style:width={`min(100cqw, calc(100cqh * ${pageSize.width / pageSize.height}))`}
		>
			{#if cached}
				{#if imageURL}<img
						src={imageURL}
						alt=""
						draggable={false}
						class="block size-full object-contain"
					/>{:else if !renderError}<Skeleton class="absolute inset-0 rounded-none" />{/if}
			{:else}
				{#key dimensionKey}
					<canvas {@attach attachPreview} class="block size-full" aria-hidden="true"></canvas>
				{/key}
			{/if}
			{#if renderError && !imageURL}
				<div
					class="absolute inset-0 grid place-items-center bg-neutral-900/90 px-2 text-center text-xs text-neutral-200"
					role="status"
				>
					{label || document.title}
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	/* Fabric owns bitmap resolution and writes inline CSS dimensions. The gallery
	   owns display size so the entire bitmap fits, including after a sync. */
	.template-preview-frame canvas {
		width: 100% !important;
		height: 100% !important;
	}
</style>
