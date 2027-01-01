<!-- Says when a clip's own transition or effect cannot run here, or has a newer version. -->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { definitionByReference, newerDefinition } from '#lib/video-editor/definitions/project.ts';
	import { definitionStatus } from '#lib/video-editor/definitions/status.svelte.ts';

	let { reference, onedit }: { reference: string; onedit: () => void } = $props();

	const refused = $derived(definitionStatus.problemsOf(reference));
	const reason = $derived(definitionStatus.reasonOf(reference));
	const newer = $derived(newerDefinition(reference));

	async function update(id: string): Promise<void> {
		const { updateClipsToNewest } = await import('#lib/video-editor/definitions/store.svelte.ts');
		if (updateClipsToNewest(id) > 0) onedit();
	}
</script>

{#if refused}
	<InlineNotice
		tone="error"
		size="compact"
		message={reason
			? `${m.video_editor_definition_refused({
					name: definitionByReference(reference)?.name ?? reference
				})} ${reason}`
			: m.video_editor_definition_refused({
					name: definitionByReference(reference)?.name ?? reference
				})}
	/>
{/if}
{#if newer}
	<div class="flex items-center justify-between gap-2 py-1 text-xs">
		<span class="text-[var(--video-editor-muted)]">{m.video_editor_definition_newer()}</span>
		<Button type="button" size="xs" variant="outline" onclick={() => void update(newer.id)}>
			{m.video_editor_definition_update_clips()}
		</Button>
	</div>
{/if}
