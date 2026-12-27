<script lang="ts">
	import { onDestroy } from 'svelte';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { isFeedbackShortcut } from '#lib/shortcuts.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';

	import { auth } from '#lib/stores/auth.ts';
	import { client } from '#lib/api/client.ts';
	import { isHostedEdition } from '#lib/edition.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { createQuery } from '@tanstack/svelte-query';
	import { founderUnreadKey, openPostQueryPolicy } from '@openpost/query-catalog';
	import { queryGET } from '#lib/query/transport.ts';

	const unread = createQuery(() => ({
		...openPostQueryPolicy(0),
		queryKey: founderUnreadKey($auth.user?.id ?? ''),
		enabled: isHostedEdition() && !!$auth.user?.id,
		refetchInterval: 20000,
		refetchOnWindowFocus: true,
		queryFn: async ({ signal }) =>
			(
				await queryGET({
					signal,
					fallback: m.feedback_load_failed(),
					request: (signal) => client.GET('/feedback/conversation/unread', { signal })
				})
			).data
	}));
	$effect(() => {
		ui.hasFounderReply = !!unread.data?.unread;
	});
	const feedback = new OnDemand(
		() => import('./feedback-dialog.svelte'),
		() => ui.isFeedbackOpen,
		() => ui.closeFeedback()
	);

	function openFeedbackBeforeItLoads(event: KeyboardEvent) {
		if (feedback.component || !isFeedbackShortcut(event)) return;
		event.preventDefault();
		ui.openFeedback();
	}

	onDestroy(() => {
		ui.closeFeedback();
		ui.hasFounderReply = false;
	});
</script>

<svelte:window onkeydown={openFeedbackBeforeItLoads} />
{#if feedback.component}
	{#key $auth.user?.id}<feedback.component />{/key}
{/if}
