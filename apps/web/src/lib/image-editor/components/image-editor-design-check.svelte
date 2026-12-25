<!-- What design.check found, as a short list people can act on before they export. -->
<script lang="ts">
	import { tick } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { checkOpenImageDesign } from '../actions/browser';
	import type { DesignCheck } from '../actions/check';
	import { runImageActions } from '../actions/run';
	import { useImageEditor } from '../editor.svelte';

	const CHECK_DELAY_MS = 600;
	const SHORT_LIST = 4;

	let { pageIDs }: { pageIDs: string[] } = $props();

	const editor = useImageEditor();
	let checks = $state.raw<DesignCheck[]>([]);
	let showAll = $state(false);
	let fixing = $state(false);
	let list = $state<HTMLUListElement>();
	const shown = $derived(showAll ? checks : checks.slice(0, SHORT_LIST));
	const pageNumbers = $derived(
		new Map(editor.document?.pages.map((page, index) => [page.id, index + 1]))
	);

	$effect(() => {
		const { document } = editor;
		const ids = pageIDs;
		if (!document) return;
		const abortController = new AbortController();
		// The preview draws first; people wait for that and not for this.
		const timer = setTimeout(async () => {
			if (abortController.signal.aborted) return;
			// A design that cannot be drawn is reported by the preview.
			const found = await checkOpenImageDesign(document, ids, abortController.signal).catch(
				() => []
			);
			if (!abortController.signal.aborted) checks = found;
		}, CHECK_DELAY_MS);
		return () => {
			abortController.abort();
			clearTimeout(timer);
		};
	});

	async function repair(check: DesignCheck): Promise<void> {
		if (!check.fix || fixing) return;
		const position = shown.filter((entry) => entry.fix).indexOf(check);
		fixing = true;
		const { document } = editor;
		try {
			const { problems } = await runImageActions({
				editor,
				services: null,
				actions: [check.fix],
				requestKey: crypto.randomUUID(),
				assertCurrent() {
					if (editor.document !== document) throw new Error('The design changed');
				}
			});
			if (problems.length) throw new Error(problems[0]!.message);
			checks = checks.filter((entry) => entry !== check);
		} catch (cause) {
			showToast(toUserMessage(cause, m.image_editor_check_fix_failed()), 'error');
		} finally {
			fixing = false;
			// The button that was pressed is gone; the keyboard goes on with the one that took its place.
			await tick();
			const buttons = list?.querySelectorAll('button') ?? [];
			buttons[Math.min(position, buttons.length - 1)]?.focus();
		}
	}
</script>

{#if checks.length > 0}
	<section class="space-y-1" aria-labelledby="image-editor-design-check">
		<h3 id="image-editor-design-check" class="text-sm font-medium">
			{m.compose_checks_optional()}
		</h3>
		<ul bind:this={list} class="divide-y">
			{#each shown as check (`${check.code}:${check.page_id}:${check.layer_ids.join()}`)}
				<li class="flex min-h-9 items-center gap-2 py-1 text-sm">
					<span class="min-w-0 flex-1 text-pretty text-muted-foreground" dir="auto">
						{#if pageIDs.length > 1}
							<span class="text-foreground tabular-nums">
								{m.image_editor_default_page_name({ number: pageNumbers.get(check.page_id) ?? 1 })}
							</span>
						{/if}
						{check.message}
					</span>
					{#if check.fix && editor.canEdit}
						<Button
							variant="ghost"
							size="sm"
							class="shrink-0"
							disabled={fixing}
							aria-label={m.image_editor_check_fix_label({ problem: check.message })}
							onclick={() => repair(check)}
						>
							{m.common_fix()}
						</Button>
					{/if}
				</li>
			{/each}
		</ul>
		{#if checks.length > shown.length}
			<Button variant="ghost" size="sm" onclick={() => (showAll = true)}>
				{m.image_editor_check_show_all({ count: checks.length })}
			</Button>
		{/if}
	</section>
{/if}
