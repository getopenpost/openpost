<script lang="ts">
	import { untrack } from 'svelte';
	import { Toaster } from 'svelte-sonner';
	// The source component, so the paste contract is tested without a package build.
	import PostEditor from '../../../../../../packages/ui/src/lib/components/post-editor.svelte';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { type PostItem } from './draft-utils';
	import { ComposerLinkTracking, type LinkTrackingAPI } from './link-tracking.svelte';
	import TrackedLinksButton from './tracked-links-button.svelte';
	import TrackedLinksDialog from './tracked-links-dialog.svelte';
	import { projectTrackedLinks, remapTrackedLinks } from './tracked-links';

	let {
		api,
		accountIds,
		onposts
	}: { api: LinkTrackingAPI; accountIds: string[]; onposts: (posts: PostItem[]) => void } =
		$props();

	let posts = $state.raw<PostItem[]>([{ key: 'post', content: '', mediaIds: [] }]);
	const accounts = untrack(() => accountIds).map(
		(id): SocialAccount => ({
			id,
			slug: id,
			platform: 'bluesky',
			account_id: id,
			account_username: id,
			account_avatar_url: '',
			instance_url: '',
			is_active: true,
			thread_replies_supported: true,
			messaging_supported: false,
			messages_enabled: false,
			grant_destination_count: 1,
			shared_grant: false
		})
	);
	const tracking = new ComposerLinkTracking(
		{
			get posts() {
				return posts;
			},
			set posts(value) {
				posts = value;
				onposts(value);
			},
			selectedWorkspaceId: 'workspace',
			selectedAccounts: accounts,
			actorId: 'actor',
			editable: true,
			getVariantContent: () => null,
			usesSeparateCaption: () => false,
			onTracked: () => {}
		},
		untrack(() => api)
	);

	function change(body: string) {
		const before = posts[0].content;
		posts = [
			{
				...posts[0],
				content: body,
				trackedLinks: remapTrackedLinks(before, body, posts[0].trackedLinks, () => true)
			}
		];
		onposts(posts);
		tracking.textChanged('post', null, before, body);
	}
</script>

<PostEditor
	id="post"
	label="Post text"
	value={{ body: posts[0].content }}
	onchange={(value: { body: string }) => change(value.body)}
	onpasted={({ start, end }: { start: number; end: number }) =>
		void tracking.pasted('post', null, start, end)}
/>
<TrackedLinksButton
	rows={tracking.rows('post', null)}
	onclick={() => tracking.open('post', null)}
/>
{#each accounts as account (account.id)}
	<p data-testid="output-{account.id}">
		{projectTrackedLinks({ body: posts[0].content }, posts[0].trackedLinks, account.id).body}
	</p>
{/each}
{#if tracking.dialog}
	<TrackedLinksDialog
		{tracking}
		disabled={false}
		accountLabel={(account) => account.account_username}
	/>
{/if}
<Toaster />
