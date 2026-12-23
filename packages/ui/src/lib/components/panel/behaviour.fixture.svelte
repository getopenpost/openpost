<script lang="ts">
	import * as Panel from './index';
	import { Button } from '../button/index';

	let {
		onBeforeClose,
		rows = 3
	}: { onBeforeClose?: () => boolean | Promise<boolean>; rows?: number } = $props();
	let open = $state(false);
</script>

<Panel.Root bind:open {onBeforeClose}>
	<Panel.Trigger>Edit link</Panel.Trigger>
	<Panel.Content>
		<Panel.Header title="Winter glazes" description="Where the link goes" />
		<form class="contents">
			<Panel.Body>
				<input aria-label="Destination" />
				{#each { length: rows }, row (row)}<p class="h-16">Row {row}</p>{/each}
			</Panel.Body>
			<Panel.Footer>
				<Panel.Close>
					{#snippet child({ props })}<Button {...props}>Cancel</Button>{/snippet}
				</Panel.Close>
			</Panel.Footer>
		</form>
	</Panel.Content>
</Panel.Root>
