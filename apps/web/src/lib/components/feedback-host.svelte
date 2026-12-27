<script lang="ts">
	import { isSupportOwner, openFeedback } from '#lib/feedback-label.ts';
	import { onDestroy } from 'svelte';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { isFeedbackShortcut } from '#lib/shortcuts.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';

	import { auth } from '#lib/stores/auth.ts';
	import { isHostedEdition } from '#lib/edition.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { founderUnreadOptions } from '@openpost/query-catalog';
	import { feedbackQueryAPI } from '#lib/query/feedback.ts';
	import { m } from '#lib/paraglide/messages.js';

	const unread = createQuery(() => ({
		...founderUnreadOptions($auth.user?.id ?? '', feedbackQueryAPI),
		enabled: isHostedEdition() && !isSupportOwner() && !!$auth.user?.id
	}));
	$effect(() => {
		ui.hasUnreadFounderMessage = !isSupportOwner() && !!$auth.user && !!unread.data?.unread;
	});
	const feedback = new OnDemand(
		() => import('./feedback-dialog.svelte'),
		() => ui.isFeedbackOpen,
		() => ui.closeFeedback()
	);

	function openFeedbackBeforeItLoads(event: KeyboardEvent) {
		if (feedback.component || !isFeedbackShortcut(event)) return;
		event.preventDefault();
		openFeedback();
	}

	onDestroy(() => {
		ui.closeFeedback();
		ui.hasUnreadFounderMessage = false;
	});
</script>

<svelte:window onkeydown={openFeedbackBeforeItLoads} />
{#if isHostedEdition()}
	<span role="status" class="sr-only">
		{#if ui.hasUnreadFounderMessage && !ui.isFeedbackOpen}{m.founder_unread()}{/if}
	</span>
{/if}
{#if feedback.component}
	{#key $auth.user?.id}<feedback.component />{/key}
{/if}
