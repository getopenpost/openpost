<script lang="ts">
	import { onDestroy } from 'svelte';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { isFeedbackShortcut } from '#lib/shortcuts.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';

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

	onDestroy(() => ui.closeFeedback());
</script>

<svelte:window onkeydown={openFeedbackBeforeItLoads} />
{#if feedback.component}<feedback.component />{/if}
