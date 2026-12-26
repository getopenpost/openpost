<script lang="ts">
	import { Label } from '@openpost/ui/components/label';
	import { Textarea } from '@openpost/ui/components/textarea';

	let note = $state('Show the first test print next to the final one. People liked the mistakes.');
</script>

<div class="grid w-full max-w-xs gap-2">
	<Label for="idea-note">Idea</Label>
	<Textarea id="idea-note" rows={4} bind:value={note} />
</div>
