<!-- One shape per run state, the same ones posts use. The words beside it say the state. -->
<script lang="ts">
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';

	let { state, class: className = 'size-4' }: { state: string; class?: string } = $props();
</script>

<span class="flex shrink-0 items-center justify-center" aria-hidden="true">
	{#if state === 'failed'}
		<ProtectedIcon icon="error" class={`${className} text-destructive`} />
	{:else if state === 'succeeded'}
		<ThemeIcon role="check" class={[className, 'text-success-foreground']} />
	{:else if state === 'skipped'}
		<ThemeIcon role="remove" class={[className, 'text-muted-foreground']} />
	{:else if state === 'running'}
		<ThemeIcon role="send" class={[className, 'text-muted-foreground']} />
	{:else}
		<ThemeIcon role="time" class={[className, 'text-muted-foreground']} />
	{/if}
</span>
