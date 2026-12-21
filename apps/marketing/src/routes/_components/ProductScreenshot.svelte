<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import X from '@lucide/svelte/icons/x';
	import ZoomOut from '@lucide/svelte/icons/zoom-out';
	import { untrack } from 'svelte';
	import { mode } from 'mode-watcher';
	import ZoomIn from '@lucide/svelte/icons/zoom-in';

	let {
		src,
		lightSrc,
		darkSrc,
		lightSrcset,
		darkSrcset,
		sizes,
		alt,
		label,
		priority = false
	}: {
		src?: string;
		lightSrc?: string;
		darkSrc?: string;
		lightSrcset?: string;
		darkSrcset?: string;
		sizes?: string;
		alt: string;
		label: string;
		priority?: boolean;
	} = $props();
	const resolvedLightSrc = $derived(lightSrc ?? src ?? '');
	const resolvedDarkSrc = $derived(darkSrc ?? src ?? '');
	const resolvedDarkSrcset = $derived(darkSrcset ?? resolvedDarkSrc);
	const activeSrcset = $derived(mode.current === 'dark' ? resolvedDarkSrcset : lightSrcset);
	const darkMedia = $derived(
		mode.current === undefined
			? '(prefers-color-scheme: dark)'
			: mode.current === 'dark'
				? 'all'
				: 'not all'
	);
	const activeSrc = $derived(mode.current === 'dark' ? resolvedDarkSrc : resolvedLightSrc);
	let link: HTMLAnchorElement;
	let thumbnail: HTMLImageElement;
	let dialog: HTMLDialogElement | undefined = $state();
	let backdrop: HTMLDivElement | undefined = $state();
	let actions: HTMLDivElement | undefined = $state();
	let viewerImage: HTMLImageElement | undefined = $state();
	let expanded = $state(false);
	let revealing = $state(false);
	let fit = $state(true);
	let viewerSrc = $state('');
	let closing = false;

	const DURATION = 300;
	const EASING = 'cubic-bezier(0.2, 0, 0.2, 1)';

	function enlarge(event: MouseEvent) {
		if (
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey ||
			!globalThis.HTMLDialogElement?.prototype.showModal
		)
			return;
		event.preventDefault();
		fit = true;
		closing = false;
		revealing = false;
		// Start from the decoded inline variant so the zoom never animates an
		// empty box, then swap to the full-size file once it is ready.
		const full = activeSrc;
		viewerSrc = thumbnail.currentSrc || full;
		if (viewerSrc !== full) {
			const preload = new Image();
			preload.src = full;
			void preload
				.decode()
				.catch(() => undefined)
				.then(() => {
					if (expanded) viewerSrc = full;
				});
		}
		expanded = true;
	}

	function reducedMotion() {
		return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;
	}

	/** The transform that places the fitted viewer image over the inline screenshot. */
	function thumbnailTransform(image: HTMLImageElement): string | undefined {
		const from = thumbnail.getBoundingClientRect();
		const box = image.getBoundingClientRect();
		if (from.width === 0 || from.bottom < 0 || from.top > innerHeight || box.width === 0)
			return undefined;
		// object-fit: contain centres the picture in its box, so the box centre
		// is the picture centre and only the contained width sets the scale.
		const ratio = image.naturalWidth / image.naturalHeight || 1.5;
		const width = Math.min(box.width, box.height * ratio);
		const dx = from.left + from.width / 2 - (box.left + box.width / 2);
		const dy = from.top + from.height / 2 - (box.top + box.height / 2);
		return `translate(${dx}px, ${dy}px) scale(${from.width / width})`;
	}

	function animateViewer(direction: 'in' | 'out'): Promise<unknown> {
		if (reducedMotion() || !backdrop || !actions || !viewerImage) return Promise.resolve();
		const options: KeyframeAnimationOptions = {
			duration: DURATION,
			easing: EASING,
			fill: 'both',
			direction: direction === 'in' ? 'normal' : 'reverse'
		};
		const transform = fit ? thumbnailTransform(viewerImage) : undefined;
		const animations = [
			backdrop.animate({ opacity: [0, 1] }, options),
			actions.animate({ opacity: [0, 1] }, options),
			viewerImage.animate(
				transform ? { transform: [transform, 'none'] } : { opacity: [0, 1] },
				options
			)
		];
		return Promise.all(animations.map((animation) => animation.finished)).then(
			() => {
				// Entry fills must not pin styles once the viewer is open.
				if (direction === 'in') for (const animation of animations) animation.cancel();
			},
			() => undefined
		);
	}

	function openViewer(node: HTMLDialogElement) {
		// Attachments track what they read; the entry runs once per opening.
		untrack(() => {
			node.showModal();
			void animateViewer('in');
		});
	}

	async function closeViewer() {
		if (closing || !dialog) return;
		closing = true;
		for (const animation of dialog.getAnimations({ subtree: true })) animation.cancel();
		await animateViewer('out');
		revealing = true;
		dialog?.close();
	}
</script>

<a
	bind:this={link}
	href={activeSrc}
	class="screenshot-link focus-ring"
	class:viewing={expanded && !revealing}
	onclick={enlarge}
	aria-label={`Enlarge ${label} screenshot`}
	aria-haspopup="dialog"
	aria-expanded={expanded}
>
	<picture>
		<source media={darkMedia} srcset={resolvedDarkSrcset} {sizes} />
		<img
			bind:this={thumbnail}
			src={activeSrc}
			srcset={activeSrcset}
			{sizes}
			{alt}
			width="2880"
			height="1920"
			loading={priority ? 'eager' : 'lazy'}
			fetchpriority={priority ? 'high' : 'auto'}
		/>
	</picture>
	<span class="zoom-hint" aria-hidden="true"><ZoomIn size={16} /> Enlarge screenshot</span>
</a>

<!-- The top layer keeps the viewer and its controls above the isolated tour artwork. -->
{#if expanded}
	<dialog
		bind:this={dialog}
		{@attach openViewer}
		aria-label={`${label} screenshot`}
		oncancel={(event) => {
			event.preventDefault();
			void closeViewer();
		}}
		onclose={() => {
			expanded = false;
			closing = false;
			link.focus({ preventScroll: true });
		}}
	>
		<div bind:this={backdrop} class="viewer-backdrop"></div>
		<div bind:this={actions} class="viewer-actions">
			<Button
				type="button"
				variant="ghost"
				class="min-h-11"
				aria-label={`Close ${label} screenshot`}
				onclick={() => void closeViewer()}
			>
				<X size={18} aria-hidden="true" />Close
			</Button>
			<Button type="button" variant="ghost" class="min-h-11" onclick={() => (fit = !fit)}>
				{#if fit}
					<ZoomIn size={18} aria-hidden="true" />Zoom in
				{:else}
					<ZoomOut size={18} aria-hidden="true" />Fit
				{/if}
			</Button>
		</div>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (Arrow keys pan the zoomed image; Escape and Close dismiss it.) -->
		<div
			class="viewer-image focus-ring"
			class:fit
			role="region"
			aria-label="Screenshot"
			tabindex="0"
			onclick={() => {
				if (fit) void closeViewer();
			}}
		>
			<img bind:this={viewerImage} src={viewerSrc} {alt} width="2880" height="1920" />
		</div>
	</dialog>
{/if}

<style>
	.screenshot-link {
		min-width: 0;
		display: block;
		position: relative;
	}
	.screenshot-link picture,
	.screenshot-link img {
		display: block;
		width: 100%;
		height: auto;
	}
	.viewing picture {
		visibility: hidden;
	}
	.zoom-hint {
		position: absolute;
		bottom: 12px;
		inset-inline-end: 12px;
		padding: 0 12px;
		border-radius: 8px;
		background: var(--background);
		color: var(--foreground);
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		font-size: 12px;
		pointer-events: none;
	}
	dialog {
		position: fixed;
		inset: 0;
		width: 100dvw;
		height: 100dvh;
		max-width: none;
		max-height: none;
		padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom)
			env(safe-area-inset-left);
		background: transparent;
		color: var(--foreground);
		overscroll-behavior: contain;
	}
	dialog::backdrop {
		background: transparent;
	}
	.viewer-backdrop {
		position: absolute;
		inset: 0;
		z-index: -1;
		background: var(--background);
	}
	dialog[open] {
		display: grid;
		grid-template-rows: auto minmax(0, 1fr);
	}
	.viewer-actions {
		display: flex;
		justify-content: space-between;
		flex-wrap: wrap;
		padding: 6px 12px;
		border-bottom: 1px solid var(--border);
	}
	.viewer-image {
		min-width: 0;
		overflow: auto;
		overscroll-behavior: contain;
		display: flex;
		outline-offset: -3px;
	}
	.viewer-image img {
		flex: none;
		margin: auto;
		width: max(1080px, 125%);
		max-width: none;
		height: auto;
	}
	.viewer-image.fit {
		cursor: zoom-out;
	}
	.viewer-image.fit img {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
</style>
