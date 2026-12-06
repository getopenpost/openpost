<script lang="ts">
	import type { PreviewModel, PreviewEditing } from '@openpost/social-preview';
	import { createQueries } from '@tanstack/svelte-query';

	import { previewCardURLs, withLinkMetadata, type LinkMetadata } from '#lib/compose-preview.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { linkPreviewQuery } from '#lib/query/link-previews.ts';

	let { model, editor }: { model: PreviewModel; editor?: PreviewEditing } = $props();
	const videoLabels = $derived({
		play: m.preview_video_play(),
		pause: m.preview_video_pause(),
		error: m.preview_video_error()
	});
	// Link cards show the linked page's own title and image, as the network scrapes them.
	// Settle on a URL before reading it, so typing one does not fetch every prefix.
	const nextCardURLs = $derived(previewCardURLs(model));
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

<section class="min-w-0" aria-label={m.compose_preview()} data-testid="composer-account-preview">
	{#await import('@openpost/social-preview')}
		<p class="py-8 text-center text-sm text-muted-foreground" role="status">{m.common_loading()}</p>
	{:then module}
		<module.SocialPreview model={previewModel} {editor} {videoLabels} />
	{:catch}
		<p class="text-sm text-muted-foreground" role="status">{m.preview_load_failed()}</p>
	{/await}
</section>
