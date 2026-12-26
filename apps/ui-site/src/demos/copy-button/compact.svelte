<script lang="ts">
	import CopyButton from '@openpost/web/lib/components/copy-button.svelte';

	const caption = 'Two inks, one very patient press.';
</script>

<div class="flex w-full max-w-sm items-center justify-between gap-3">
	<p class="min-w-0 text-sm">{caption}</p>
	<CopyButton
		value={caption}
		scopeKey="caption"
		label="Copy caption"
		errorMessage="Your browser blocked the copy."
		variant="ghost"
		size="icon-sm"
		compact="always"
	/>
</div>
