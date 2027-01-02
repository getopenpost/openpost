<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries from '#lib/components/object-menu-entries.svelte';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { publicationMasonry } from '#lib/publication-masonry.ts';
	import { publicationPreviewMedia } from '#lib/publication-preview.ts';
	import { formatRelativeTime } from '#lib/relative-time.ts';
	import type { DraftSelection } from './draft-selection.svelte.ts';
	import type { PostCommands } from './post-commands.svelte.ts';
	import PostDraftState from './post-draft-state.svelte';
	import {
		failedDestinations,
		postBucket,
		postLabel,
		postNetworks,
		type PostItem
	} from './post-item.ts';
	import PostNetworks from './post-networks.svelte';
	import PostReview from './post-review.svelte';
	import { postMoment } from './post-timeline.ts';
	import { headlineLabel, momentLabel } from './post-time.ts';
	import { SvelteSet } from 'svelte/reactivity';

	let {
		posts,
		accounts,
		commands,
		selection,
		now
	}: {
		posts: PostItem[];
		accounts: SocialAccount[];
		commands: PostCommands;
		selection: DraftSelection;
		now: number;
	} = $props();

	const missing = new SvelteSet<string>();

	/** Another post can share the picture, so it may already be gone when this one fails to load. */
	function leaveOut(picture: { id: string } | undefined) {
		if (picture) missing.add(picture.id);
	}

	/** The picture's own shape, held between a tall portrait and a wide banner. */
	function shape({ width, height }: { width?: number; height?: number }) {
		if (!width || !height) return '4 / 3';
		return String(Math.min(1.91, Math.max(0.8, width / height)));
	}
</script>

<div
	class="publication-masonry"
	use:publicationMasonry
	data-testid={posts[0] && postBucket(posts[0].publication) === 'draft'
		? 'draft-gallery'
		: 'publication-grid'}
>
	{#each posts as post (post.id)}
		{@const { publication } = post}
		{@const bucket = postBucket(publication)}
		{@const media = publicationPreviewMedia(publication)}
		{@const picture = media && !missing.has(media.id) ? media : undefined}
		{@const words = post.words || m.common_untitled_post()}
		{@const networks = postNetworks(post.destinations, accounts)}
		{@const picking = selection.active && bucket === 'draft'}
		{@const picked = picking && selection.has(post.id)}
		{@const reason =
			bucket === 'failed'
				? (failedDestinations(post)[0]?.error_message ?? m.activity_unknown_failure())
				: ''}
		<ContextMenu.Root>
			<ContextMenu.Trigger disabled={picking}>
				{#snippet child({ props })}
					<article
						{...props}
						data-post-id={post.id}
						class={[
							'relative min-w-0 scroll-mt-4 scroll-mb-28 overflow-hidden rounded-xl border bg-card text-card-foreground hover:border-foreground/30 has-[[data-post-open]:focus-visible]:ring-2 has-[[data-post-open]:focus-visible]:ring-ring',
							picked && 'border-primary bg-primary/5'
						]}
					>
						{#if picture}
							<div class="overflow-hidden bg-muted" style:aspect-ratio={shape(picture)}>
								{#if picture.poster_thumbnail_url}
									<img
										src={getAuthenticatedMediaURL(picture.poster_thumbnail_url)}
										alt=""
										loading="lazy"
										decoding="async"
										class="size-full object-cover"
										onerror={() => leaveOut(picture)}
									/>
								{:else}
									<MediaPreviewImage
										mediaId={picture.id}
										alt=""
										class="size-full object-cover"
										onMissing={() => leaveOut(picture)}
									/>
								{/if}
							</div>
						{/if}
						<div class={picture ? 'px-4 pt-3' : 'px-4 pt-4'}>
							<svelte:element
								this={picking ? 'button' : 'a'}
								type={picking ? 'button' : undefined}
								href={picking
									? undefined
									: resolveAppPath(`/publications/${encodeURIComponent(post.id)}`)}
								onclick={picking ? () => selection.toggle(post.id) : undefined}
								role={picking ? 'button' : 'link'}
								data-post-open
								aria-pressed={picking ? picked : undefined}
								aria-disabled={picking && !selection.canPick(post.id) ? true : undefined}
								dir="auto"
								class={[
									'w-full text-ui-start [overflow-wrap:anywhere] whitespace-pre-line outline-none after:absolute after:inset-0',
									picture
										? 'line-clamp-3 text-sm leading-6'
										: 'line-clamp-8 text-base leading-7 font-medium',
									!post.words && 'text-muted-foreground'
								]}
							>
								{words}
							</svelte:element>
							{#if reason}
								<p class="mt-2 line-clamp-2 text-xs [overflow-wrap:anywhere] text-destructive">
									{reason}
								</p>
							{/if}
							<p class="mt-2 text-xs text-muted-foreground empty:hidden">
								{#if bucket === 'draft'}
									<PostDraftState {post} timeZone={commands.timeZone} {now} />
								{:else}
									<PostReview state={publication.review_state} />
								{/if}
							</p>
						</div>
						<div class="flex min-h-12 items-center gap-2 ps-4 pe-2 text-xs text-muted-foreground">
							{#if picking}
								<span class="relative z-1 flex">
									<Checkbox
										checked={picked}
										disabled={!selection.canPick(post.id)}
										aria-label={m.batch_select_post()}
										aria-describedby={`post-words-${post.id}`}
										onCheckedChange={() => selection.toggle(post.id)}
									/>
									<span id={`post-words-${post.id}`} class="sr-only">{postLabel(words, 80)}</span>
								</span>
							{/if}
							<span class="min-w-0 flex-1 truncate tabular-nums">
								{#if bucket === 'draft'}
									{m.image_editor_design_edited({
										time: formatRelativeTime(publication.updated_at || publication.created_at, now)
									})}
								{:else}
									{momentLabel(postMoment(post), commands.timeZone, now)}
									{#if publication.headline_metric}
										· {headlineLabel(publication.headline_metric)}
									{/if}
								{/if}
							</span>
							<span class="relative z-1">
								<PostNetworks {networks} limit={3} links={bucket === 'published'} />
							</span>
							{#if !picking}
								<ObjectActionsMenu
									class="relative z-1"
									label={m.publication_menu_actions_for({ title: postLabel(words, 40) })}
									entries={commands.menu(post)}
								/>
							{/if}
						</div>
					</article>
				{/snippet}
			</ContextMenu.Trigger>
			<ContextMenu.Content class="min-w-52">
				<ObjectMenuEntries kind="context" entries={commands.menu(post)} />
			</ContextMenu.Content>
		</ContextMenu.Root>
	{/each}
</div>
