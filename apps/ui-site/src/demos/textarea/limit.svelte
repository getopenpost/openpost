<script lang="ts">
	import { Label } from '@openpost/ui/components/label';
	import { Textarea } from '@openpost/ui/components/textarea';

	const limit = 80;
	let alt = $state('Two risograph prints drying on a line in the studio, one orange and one blue.');
	const over = $derived(alt.length > limit);
</script>

<div class="grid w-full max-w-sm gap-2">
	<div class="flex items-baseline justify-between">
		<Label for="alt-text">Alt text</Label>
		<span
			id="alt-count"
			class={['text-xs tabular-nums', over ? 'text-destructive' : 'text-muted-foreground']}
			>{alt.length}/{limit}</span
		>
	</div>
	<Textarea id="alt-text" bind:value={alt} aria-invalid={over} aria-describedby="alt-count" />
</div>
