<script lang="ts">
	import InlineNotice from '@openpost/web/lib/components/inline-notice.svelte';
</script>

<div class="grid gap-3">
	<InlineNotice message="Instagram crops this picture to a square." />
	<InlineNotice tone="success" message="“Studio tour in 40 seconds” is live on TikTok." />
	<InlineNotice tone="warning" message="Bluesky shows only the first four pictures." />
	<InlineNotice tone="error" message="LinkedIn refused the post. The video is too long." />
</div>
