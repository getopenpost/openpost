<script lang="ts" module>
	// Loaded once, then rendered synchronously, so switching accounts never flashes a loading state.
	let previewModule = $state.raw<typeof import('@openpost/social-preview') | null>(null);
	let previewRequest: Promise<void> | undefined;

	export function loadPreview(): Promise<void> {
		previewRequest ??= import('@openpost/social-preview').then(
			(module) => {
				previewModule = module;
			},
			(cause) => {
				previewRequest = undefined;
				throw cause;
			}
		);
		return previewRequest;
	}
</script>

<script lang="ts">
	import type { PreviewModel, PreviewEditing } from '@openpost/social-preview';
	import { createQueries } from '@tanstack/svelte-query';
	import { onMount } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';

	import { previewCardURLs, withLinkMetadata, type LinkMetadata } from '#lib/compose-preview.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { previewLabels } from '#lib/preview-labels.ts';
	import { linkPreviewQuery } from '#lib/query/link-previews.ts';
	import { loadBundledFontStylesheet } from '#lib/themes/bundled-fonts.ts';

	let {
		model,
		editor,
		activeSegmentId,
		guest = false
	}: {
		model: PreviewModel;
		editor?: PreviewEditing;
		/** The post being written; its place in a thread preview is kept in view. */
		activeSegmentId?: string;
		/** Someone without an account is looking, so nothing here may call the signed-in API. */
		guest?: boolean;
	} = $props();
	let section: HTMLElement;
	$effect(() => {
		if (!activeSegmentId || !previewModule) return;
		section
			.querySelector(`[data-preview-segment="${CSS.escape(activeSegmentId)}"]`)
			?.scrollIntoView({
				block: 'nearest',
				behavior: prefersReducedMotion.current ? 'instant' : 'smooth'
			});
	});
	const labels = $derived(previewLabels());
	let failed = $state(false);
	$effect(() => {
		if (
			model.platform === 'youtube' ||
			model.platform === 'googlebusiness' ||
			model.platform === 'linkedin' ||
			model.platform === 'instagram'
		) {
			void loadBundledFontStylesheet('Roboto').catch(() => undefined);
		}
	});
	onMount(() => {
		loadPreview().catch(() => (failed = true));
	});
	// Link cards show the linked page's own title and image, as the network scrapes them.
	// Settle on a URL before reading it, so typing one does not fetch every prefix.
	const nextCardURLs = $derived(guest ? [] : previewCardURLs(model));
	let cardURLs = $state<string[]>([]);
	$effect(() => {
		const next = nextCardURLs;
		if (next.join('\n') === cardURLs.join('\n')) return;
		const timer = setTimeout(() => (cardURLs = next), 600);
		return () => clearTimeout(timer);
	});
	const linkPreviews = createQueries(() => ({ queries: cardURLs.map(linkPreviewQuery) }));
	const previewModel = $derived.by(() => {
		const metadata = new Map<string, LinkMetadata>();
		linkPreviews.forEach((query, index) => {
			if (query.data && cardURLs[index]) metadata.set(cardURLs[index], query.data);
		});
		return withLinkMetadata(model, metadata);
	});
</script>

<section
	bind:this={section}
	class="min-w-0"
	aria-label={m.compose_preview()}
	data-testid="composer-account-preview"
>
	{#if previewModule}
		<previewModule.SocialPreview model={previewModel} {editor} {labels} />
	{:else if failed}
		<p class="text-sm text-muted-foreground" role="status">{m.preview_load_failed()}</p>
	{:else}
		<p class="sr-only" role="status">{m.common_loading()}</p>
	{/if}
</section>
