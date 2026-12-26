<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
</script>

<Tip label="Choose an account first">
	{#snippet trigger(props)}
		<!-- A disabled button gets no pointer events, so the wrapper takes them. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<span {...props} tabindex="0" class="inline-flex"><Button disabled>Schedule</Button></span>
	{/snippet}
</Tip>
