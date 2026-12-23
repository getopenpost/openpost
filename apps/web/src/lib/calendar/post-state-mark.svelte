<script lang="ts">
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { PostState } from './calendar-item.ts';

	/** A different shape for every state, so colour only repeats what the shape says. */
	let { state, class: className = 'size-3' }: { state: PostState; class?: string } = $props();
</script>

{#if state === 'draft'}
	<ThemeIcon role="edit" class={className} />
{:else if state === 'scheduled'}
	<ThemeIcon role="time" class={className} />
{:else if state === 'sending'}
	<ThemeIcon role="send" class={className} />
{:else if state === 'published'}
	<ThemeIcon role="check" class={className} />
{:else if state === 'retrying'}
	<ThemeIcon role="refresh" class={className} />
{:else}
	<ProtectedIcon icon="error" class={className} />
{/if}
