<script lang="ts">
	const styles = {
		display: 'Made by hand',
		title: 'Autumn print sale',
		body: 'The second print is always better than the first.',
		label: 'Paper size',
		metadata: 'Edition 12 of 40',
		code: 'little-tram/print-sale'
	};
</script>

<dl class="grid w-full gap-5">
	{#each Object.entries(styles) as [type, sample] (type)}
		<div class="grid gap-1">
			<dt class="text-xs text-muted-foreground">{type}</dt>
			<dd data-theme-type={type} class="min-w-0 break-words">{sample}</dd>
		</div>
	{/each}
</dl>
