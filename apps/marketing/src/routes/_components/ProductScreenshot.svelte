<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import X from '@lucide/svelte/icons/x';
	import ZoomOut from '@lucide/svelte/icons/zoom-out';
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
	let expanded = $state(false);
	let fit = $state(false);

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
		fit = false;
		expanded = true;
	}
</script>

<a
	bind:this={link}
	href={activeSrc}
	class="screenshot-link focus-ring"
	onclick={enlarge}
	aria-label={`Enlarge ${label} screenshot`}
	aria-haspopup="dialog"
	aria-expanded={expanded}
>
	<picture>
		<source media={darkMedia} srcset={resolvedDarkSrcset} {sizes} />
		<img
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
		{@attach (node) => node.showModal()}
		aria-label={`${label} screenshot`}
		onclose={() => {
			expanded = false;
			link.focus({ preventScroll: true });
		}}
	>
		<form method="dialog" class="viewer-actions">
			<Button
				variant="ghost"
				class="min-h-11"
				aria-label={`Close ${label} screenshot`}
				type="submit"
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
		</form>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (Arrow keys pan the zoomed image.) -->
		<div
			class="viewer-image focus-ring"
			class:fit
			role="region"
			aria-label="Screenshot"
			tabindex="0"
		>
			<img src={activeSrc} {alt} width="2880" height="1920" />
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
		background: var(--background);
		color: var(--foreground);
		overscroll-behavior: contain;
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
	.viewer-image.fit img {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
</style>
