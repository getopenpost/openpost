<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
</script>

<div class="grid w-full max-w-xs gap-2">
	<Label for="campaign"
		>Campaign <span class="font-normal text-muted-foreground">Optional</span></Label
	>
	<Input id="campaign" placeholder="Autumn sale" />
</div>
