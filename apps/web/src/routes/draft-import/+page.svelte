<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { readToolDraft, storeToolDraft } from '#lib/composer/tool-draft-storage.ts';
	import {
		draftTransferMessageSchema,
		draftTransferOrigin,
		draftTransferTimeoutMS
	} from '@openpost/draft-transfer';
	import { z } from 'zod';

	let failed = $state(false);
	const token = $derived(page.url.searchParams.get('token') ?? '');
	function openComposer() {
		const destination = `/?tool_draft=${encodeURIComponent(token)}`;
		void goto(resolveAppPath(`/login?redirect=${encodeURIComponent(destination)}`));
	}

	onMount(() => {
		if (!z.uuid().safeParse(token).success) {
			failed = true;
			return;
		}
		let disposed = false;
		let interval: number | undefined;
		const opener = window.opener;
		const ready = () => {
			opener.postMessage({ type: 'openpost:tool-ready', token }, draftTransferOrigin);
		};
		const stopRequests = () => {
			window.clearInterval(interval);
			window.removeEventListener('message', receive);
		};
		const dispose = () => {
			disposed = true;
			stopRequests();
			window.clearTimeout(timeout);
		};
		const receive = async (event: MessageEvent) => {
			if (!opener || event.origin !== draftTransferOrigin || event.source !== opener) return;
			const parsed = draftTransferMessageSchema.safeParse(event.data);
			if (!parsed.success || parsed.data.token !== token) return;
			stopRequests();
			try {
				await storeToolDraft(token, parsed.data.draft);
				if (disposed) return;
				window.clearTimeout(timeout);
				opener.postMessage({ type: 'openpost:tool-saved', token }, draftTransferOrigin);
				openComposer();
			} catch {
				if (disposed) return;
				dispose();
				failed = true;
				opener.postMessage({ type: 'openpost:tool-error', token }, draftTransferOrigin);
			}
		};
		const timeout = window.setTimeout(() => {
			dispose();
			failed = true;
		}, draftTransferTimeoutMS);
		void readToolDraft(token)
			.then((draft) => {
				if (disposed) return;
				if (draft) {
					window.clearTimeout(timeout);
					openComposer();
				} else if (!opener) {
					dispose();
					failed = true;
				} else {
					window.addEventListener('message', receive);
					interval = window.setInterval(ready, 1000);
					ready();
				}
			})
			.catch(() => {
				if (disposed) return;
				dispose();
				failed = true;
			});
		return dispose;
	});
</script>

<svelte:head
	><title>{m.tool_draft_opening()} | {appBranding.profile.display_name}</title><meta
		name="robots"
		content="noindex"
	/></svelte:head
>
<div class="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center gap-4 px-4 py-12">
	{#if failed}
		<InlineNotice tone="error" message={m.tool_draft_transfer_failed()} />
		<Button href="https://openpo.st/tools" variant="outline">{m.tool_draft_back_to_tools()}</Button>
	{:else}
		<p role="status">{m.tool_draft_opening()}</p>
	{/if}
</div>
