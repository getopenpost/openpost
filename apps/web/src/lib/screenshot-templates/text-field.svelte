<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Label } from '@openpost/ui/components/label';
	let {
		label,
		value,
		oninput,
		multiline = false,
		maxlength = 100
	}: {
		label: string;
		value: string;
		oninput: (value: string) => void;
		multiline?: boolean;
		maxlength?: number;
	} = $props();
	const id = $props.id();
</script>

<div class="space-y-1.5">
	<Label for={id}>{label}</Label>
	{#if multiline}<Textarea
			{id}
			{value}
			{maxlength}
			rows={3}
			oninput={(event) => oninput(event.currentTarget.value)}
		/>{:else}<Input
			{id}
			{value}
			{maxlength}
			oninput={(event) => oninput(event.currentTarget.value)}
		/>{/if}
</div>
