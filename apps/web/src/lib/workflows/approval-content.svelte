<script lang="ts">
	import type { SocialAccount } from '#lib/api/client.ts';
	import { destinationAccountLabel } from '#lib/components/account-presentation.ts';
	import type { components } from '#lib/api/types.js';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	let {
		publication,
		accounts
	}: { publication: components['schemas']['PublicationResponse']; accounts: SocialAccount[] } =
		$props();
	type Content = {
		title?: string;
		body?: string;
		description?: string;
		url?: string;
		media?: components['schemas']['MediaSummary'][] | null;
	};
</script>

{#snippet content(value: Content)}
	<div class="space-y-2 text-sm break-words">
		{#if value.title && value.title !== value.body}<div>
				<p class="text-xs text-muted-foreground">{m.workflows_sample_title()}</p>
				<p class="font-medium">{value.title}</p>
			</div>{/if}
		{#if value.body}<div>
				{#if value.title && value.title !== value.body}<p class="text-xs text-muted-foreground">
						{m.compose_body()}
					</p>{/if}
				<p class="whitespace-pre-wrap">{value.body}</p>
			</div>{/if}
		{#if value.description && value.description !== value.body && value.description !== value.title}<div
			>
				<p class="text-xs text-muted-foreground">{m.common_description()}</p>
				<p class="whitespace-pre-wrap">{value.description}</p>
			</div>{/if}
		{#if value.url}<p class="break-all text-muted-foreground">{value.url}</p>{/if}
		{#each value.media ?? [] as media (media.id)}
			<figure class="overflow-hidden rounded-md border">
				{#if media.mime_type.startsWith('image/')}<MediaPreviewImage
						mediaId={media.id}
						thumbnailSize="original"
						alt={media.alt_text || media.original_filename}
						class="max-h-64 w-full object-contain"
					/>
				{:else if media.mime_type.startsWith('video/')}<video
						src={getAuthenticatedMediaURL(media.url)}
						class="max-h-64 w-full"
						controls
						muted
						playsinline
					></video>
				{:else if media.mime_type.startsWith('audio/')}<audio
						src={getAuthenticatedMediaURL(media.url)}
						class="w-full"
						controls
					></audio>{/if}
				<figcaption class="p-2 text-xs text-muted-foreground">
					{media.original_filename}{#if media.alt_text}<p class="mt-1">{media.alt_text}</p>{/if}
				</figcaption>
			</figure>
		{/each}
	</div>
{/snippet}

<div class="space-y-4">
	{#if publication.renditions?.length}
		{@const several = publication.renditions.length > 1}
		{#if several}<h4 class="text-xs font-medium text-muted-foreground">
				{m.common_destinations()}
			</h4>{/if}
		{#each publication.renditions as rendition (rendition.id)}
			{@const account = accounts.find((account) => account.id === rendition.social_account_id)}
			<article class="space-y-3 {several ? 'border-t pt-3' : ''}">
				<h5 class="flex items-center gap-2 text-sm font-medium">
					<SocialAccountAvatar
						name={rendition.account?.display_name ??
							account?.account_username ??
							rendition.platform}
						platform={rendition.account?.platform ?? rendition.platform}
						avatarUrl={rendition.account?.avatar_url ?? account?.account_avatar_url ?? ''}
						size="sm"
					/><span class="min-w-0 break-words"
						>{rendition.account?.display_name ??
							(account
								? destinationAccountLabel(account)
								: getPlatformName(rendition.platform))}</span
					>
				</h5>
				{#if rendition.segments?.length}
					{#each rendition.segments as segment (segment.id)}<div class="border-s-2 ps-3">
							{@render content(segment)}
						</div>{/each}
				{:else}{@render content(rendition)}{/if}
			</article>
		{/each}
	{:else if publication.segments?.length}
		{#each publication.segments as segment (segment.id)}<div class="border-s-2 ps-3">
				{@render content(segment)}
			</div>{/each}
	{:else}{@render content({
			title: publication.title,
			body: publication.source_text,
			url: publication.source_url,
			media: publication.media
		})}{/if}
</div>
