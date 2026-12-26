<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Label } from '@openpost/ui/components/label';

	let agreed = $state(false);
</script>

<div class="grid max-w-sm gap-4">
	<Label class="items-start font-normal">
		<Checkbox bind:checked={agreed} class="mt-0.5" />
		This video promotes my own business
	</Label>
	<Button class="justify-self-start" disabled={!agreed}>Continue</Button>
</div>
