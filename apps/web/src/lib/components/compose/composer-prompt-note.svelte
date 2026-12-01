<!--
	A writing prompt opened from Prompts, shown above the editor as guidance.
	The example stays folded away: it is someone else's post, not yours.
-->
<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import type { PendingPrompt } from '#lib/stores/ui.svelte.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';

	let { prompt, onDismiss }: { prompt: PendingPrompt; onDismiss: () => void } = $props();
	let showExample = $state(false);
</script>

<section
	class="mt-2 mb-1 rounded-lg border bg-muted/30 px-3 py-2"
	aria-label={m.compose_writing_prompt()}
	data-testid="composer-prompt-note"
>
	<div class="flex items-start gap-2">
		<ThemeIcon role="idea" class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
		<div class="min-w-0 flex-1">
			<p class="text-xs font-medium text-muted-foreground">{m.compose_writing_prompt()}</p>
			<p class="text-sm" dir="auto">{prompt.text}</p>
			{#if prompt.example}
				<button
					type="button"
					class="mt-1 min-h-8 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					aria-expanded={showExample}
					onclick={() => (showExample = !showExample)}
				>
					{showExample ? m.compose_prompt_hide_example() : m.compose_prompt_show_example()}
				</button>
				{#if showExample}
					<p class="mt-1 border-s-2 ps-2 text-sm text-muted-foreground" dir="auto">
						{prompt.example}
					</p>
				{/if}
			{/if}
		</div>
		<Tip label={m.compose_prompt_dismiss()}>
			{#snippet trigger(tipProps)}
				<Button
					{...tipProps}
					variant="ghost"
					size="icon-sm"
					class="shrink-0"
					aria-label={m.compose_prompt_dismiss()}
					onclick={onDismiss}
				>
					<ThemeIcon role="close" class="size-4" />
				</Button>
			{/snippet}
		</Tip>
	</div>
</section>
