<script lang="ts">
	import * as InputGroup from '@openpost/ui/components/input-group';

	let reply = $state('Yes, we ship to Porto. Orders leave on Fridays.');
</script>

<InputGroup.Root class="max-w-sm">
	<InputGroup.Textarea bind:value={reply} aria-label="Reply" rows={3} />
	<InputGroup.Addon align="block-end">
		<InputGroup.Text class="tabular-nums">{300 - reply.length}</InputGroup.Text>
		<InputGroup.Button variant="default" class="ms-auto" disabled={!reply}>Reply</InputGroup.Button>
	</InputGroup.Addon>
</InputGroup.Root>
