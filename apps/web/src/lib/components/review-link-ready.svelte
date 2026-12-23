<!-- A new review link, shown once. -->
<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import CopyButton from './copy-button.svelte';
	import { reviewLinkPromise } from '#lib/review-links.ts';
	import { m } from '#lib/paraglide/messages.js';

	let { url, until, posts }: { url: string; until: Date; posts: number } = $props();
</script>

<div class="grid min-w-0 gap-3" role="status">
	<div class="flex min-w-0 items-start gap-2">
		<Input
			readonly
			data-feedback-redact
			value={url}
			dir="ltr"
			class="min-w-0 flex-1 text-xs"
			aria-label={m.review_by_link()}
			onfocus={(event) => event.currentTarget.select()}
		/>
		<CopyButton
			value={url}
			scopeKey={url}
			label={m.common_copy_link()}
			errorMessage={m.review_copy_failed()}
		/>
	</div>
	<p class="text-sm text-pretty">
		{reviewLinkPromise(until, posts)}
		<span class="text-muted-foreground">{m.review_link_once()}</span>
	</p>
</div>
