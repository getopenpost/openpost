<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import AnalyticsNetworkProfile from './analytics-network-profile.svelte';

	type Performance = components['schemas']['AccountPerformance'];
	let { width }: { width: number } = $props();

	const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
	function account(
		platform: string,
		visibility: number | null,
		engagement: number | null,
		followers: number | null,
		delta: number | null,
		posts: number
	): Performance {
		return {
			account_id: `${platform}-${visibility}`,
			platform,
			username: platform,
			status: 'active',
			published: posts,
			publication_count: posts,
			followers: followers ?? undefined,
			follower_delta: delta ?? undefined,
			visibility: { value: visibility ?? 0, measured: visibility === null ? 0 : posts || 1 },
			engagement: { value: engagement ?? 0, measured: engagement === null ? 0 : posts || 1 }
		};
	}

	// The networks from the reported screenshot, with LinkedIn split across two accounts.
	const items = [
		account('linkedin', 2000, 20, 6000, 500, 4),
		account('linkedin', 1600, 18, 5400, 250, 3),
		account('threads', 5900, 66, 88, 7, 7),
		// Engagement without visibility must not inflate the Threads rate.
		account('threads', null, 40, null, null, 1),
		account('youtube', null, null, 5100, 0, 0),
		account('x', 390, 7, 750, -12, 3),
		account('tiktok', 0, 0, 1000, 0, 0),
		account('instagram', null, null, 1000, null, 0),
		account('mastodon', 140, 3, 772, 4, 2)
	];
</script>

<div class="dark bg-background p-4 text-foreground">
	<section class="rounded-xl border border-border bg-card p-4 sm:p-5" style:width="{width}px">
		<h2 class="mb-2 text-base font-medium">Network profile</h2>
		<AnalyticsNetworkProfile {items} formatValue={(value) => compact.format(value)} />
	</section>
</div>
