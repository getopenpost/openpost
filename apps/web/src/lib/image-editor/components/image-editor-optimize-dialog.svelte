<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';

	let { open = $bindable(), oncontinue }: { open: boolean; oncontinue: () => void } = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.image_editor_optimize_title()}</Dialog.Title>
			<Dialog.Description>{m.image_editor_optimize_body()}</Dialog.Description>
		</Dialog.Header>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>

			<Button
				onclick={() => {
					open = false;
					oncontinue();
				}}>{m.image_editor_optimize_continue()}</Button
			>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
