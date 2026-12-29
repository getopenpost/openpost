<script lang="ts">
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getLinkQR, type LinkQRFormat, type TrackedLink } from '#lib/query/tracked-links.ts';
	import { shortLabel } from './format.ts';

	let {
		open = $bindable(false),
		workspaceId,
		link
	}: { open?: boolean; workspaceId: string; link: TrackedLink | undefined } = $props();

	let preview = $state('');
	let error = $state('');
	let downloading = $state<LinkQRFormat | ''>('');
	let attempt = $state(0);
	let active: AbortController | undefined;

	$effect(() => {
		void attempt;
		if (!open || !link) return;
		const controller = new AbortController();
		active = controller;
		downloading = '';
		preview = '';
		error = '';
		getLinkQR(workspaceId, link.id, 'png', controller.signal)
			.then((url) => {
				if (!controller.signal.aborted) preview = url;
			})
			.catch((cause) => {
				if (controller.signal.aborted || isAbortError(cause)) return;
				error = toUserMessage(cause, m.links_qr_failed());
			});
		return () => {
			controller.abort();
			active = undefined;
		};
	});

	function dataURLBlob(url: string): Blob {
		const [header = '', body = ''] = url.split(/,(.*)/s);
		const type = header.slice('data:'.length).split(';', 1)[0] ?? '';
		if (!header.endsWith(';base64')) return new Blob([decodeURIComponent(body)], { type });
		const bytes = Uint8Array.from(atob(body), (character) => character.charCodeAt(0));
		return new Blob([bytes], { type });
	}

	async function download(format: LinkQRFormat) {
		const target = link;
		if (!target || downloading || !active) return;
		const { signal } = active;
		downloading = format;
		error = '';
		try {
			const url = await getLinkQR(workspaceId, target.id, format, signal);
			if (signal.aborted) return;
			downloadBlob(dataURLBlob(url), `${target.slug || 'link'}-qr.${format}`);
		} catch (cause) {
			if (!signal.aborted) error = toUserMessage(cause, m.links_qr_failed());
		} finally {
			if (!signal.aborted) downloading = '';
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.links_qr()}</Dialog.Title>
			<Dialog.Description>{m.links_qr_shared()}</Dialog.Description>
		</Dialog.Header>
		{#if link}
			{#if error}
				<InlineNotice tone="error" message={error}>
					{#snippet actions()}
						{#if !preview}
							<Button size="sm" variant="outline" onclick={() => (attempt += 1)}>
								{m.common_retry()}
							</Button>
						{/if}
					{/snippet}
				</InlineNotice>
			{/if}
			{#if preview}
				<img
					src={preview}
					alt={m.links_qr_alt({ url: shortLabel(link) })}
					class="mx-auto aspect-square w-56 max-w-full rounded-md border"
				/>
			{:else if !error}
				<Skeleton class="mx-auto aspect-square w-56 max-w-full" />
			{/if}
			<p class="text-center text-sm break-all" dir="ltr">{shortLabel(link)}</p>
			<div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2">
				{#each ['png', 'svg'] as const as format (format)}
					<Button
						multiline
						variant="outline"
						disabled={!preview || Boolean(downloading)}
						onclick={() => download(format)}
					>
						{m.links_download_format({ format: format.toUpperCase() })}
					</Button>
				{/each}
			</div>
		{/if}
	</Dialog.Content>
</Dialog.Root>
