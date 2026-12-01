<script lang="ts">
	import { z } from 'zod';
	import { createPreviewModel, normalizePreviewPlatform } from '@openpost/social-preview';
	import type { SocialAccount } from '#lib/api/client.ts';
	import ComposerPreview from '#lib/components/composer-preview.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { formatSocialAccountName } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	let { output, accounts }: { output: unknown; accounts: SocialAccount[] } = $props();
	const schema = z.object({
		posts: z
			.array(
				z.object({
					account_id: z.string(),
					platform: z.string(),
					segments: z.array(z.string()).catch([]),
					warnings: z.array(z.string()).nullish()
				})
			)
			.catch([]),
		skipped: z
			.array(z.object({ account_id: z.string(), platform: z.string(), reason: z.string() }))
			.catch([])
	});
	const parsed = $derived(schema.safeParse(output));
	const posts = $derived(parsed.success ? parsed.data.posts : []);
	const skipped = $derived(parsed.success ? parsed.data.skipped : []);
	function accountName(id: string, platform: string) {
		const account = accounts.find((item) => item.id === id);
		return account
			? formatSocialAccountName(account.account_username, account.platform, account.alias ?? '')
			: platform;
	}
	function model(post: (typeof posts)[number]) {
		const account = accounts.find((item) => item.id === post.account_id);
		return createPreviewModel({
			platform: normalizePreviewPlatform(account?.platform ?? post.platform),
			identity: {
				displayName: accountName(post.account_id, post.platform),
				handle: account?.account_username ?? '',
				avatarUrl: account?.account_avatar_url
			},
			format: post.segments.length > 1 ? 'thread' : 'post',
			segments: post.segments.map((text, index) => ({
				id: `${post.account_id}-${index}`,
				text,
				media: []
			}))
		});
	}
</script>

<div class="space-y-4">
	<p class="text-xs text-muted-foreground">{m.workflows_build_test_note()}</p>
	{#each posts as post (post.account_id)}
		<section class="space-y-2" aria-label={accountName(post.account_id, post.platform)}>
			<h3 class="text-sm font-medium">{accountName(post.account_id, post.platform)}</h3>
			<ComposerPreview model={model(post)} />
			{#each post.warnings ?? [] as warning (warning)}<InlineNotice
					tone="warning"
					size="compact"
					message={warning}
				/>{/each}
		</section>
	{/each}
	{#each skipped as item (item.account_id)}<InlineNotice
			tone="warning"
			size="compact"
			message={m.workflows_build_test_skipped({
				account: accountName(item.account_id, item.platform),
				reason: item.reason
			})}
		/>{/each}
	{#if !posts.length && !skipped.length}<p class="text-sm text-muted-foreground">
			{m.workflows_no_output()}
		</p>{/if}
</div>
