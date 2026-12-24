<!-- Three posts to start from. Blank cards wait in place and turn over when their words are here. -->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { turn } from './arrive.ts';
	import type { StartPost, WebsiteStart } from './start.svelte.ts';

	let { start }: { start: WebsiteStart } = $props();

	const found = $derived(start.found);
	const still = $derived(start.restored);
	const waiting = $derived(start.phase === 'reading' && !start.has('posts'));

	function purpose(post: StartPost): string {
		switch (post.purpose) {
			case 'what':
				return m.website_start_post_what();
			case 'detail':
				return m.website_start_post_detail();
			case 'question':
				return m.website_start_post_question();
		}
	}
</script>

<section aria-labelledby="first-posts" class="min-w-0">
	<h2 id="first-posts" class="mb-3 text-sm font-medium">{m.website_start_posts()}</h2>
	{#if waiting || found.posts.length}
		<ol class="grid gap-3">
			{#each [0, 1, 2] as index (index)}
				{@const post = found.posts[index]}
				{#if waiting || post}
					<li class="grid min-w-0 *:[grid-area:1/1]">
						{#if post?.removed}
							<div
								class="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-dashed py-1 ps-4 pe-1.5 text-sm text-muted-foreground"
							>
								{m.website_start_post_removed({ name: purpose(post) })}
								<Button variant="ghost" size="sm" onclick={() => (post.removed = false)}
									>{m.common_undo()}</Button
								>
							</div>
						{:else if post}
							<article
								class="grid content-start gap-3 rounded-lg border bg-card p-4 text-card-foreground"
								in:turn={{ index, face: 'written', still }}
							>
								<header class="flex items-center gap-2.5">
									{#if found.logo}
										<img
											src={found.logo.data_url}
											alt=""
											class="size-8 shrink-0 rounded-full border bg-white object-contain p-1"
										/>
									{/if}
									<p class="min-w-0 flex-1 truncate text-ui-start text-sm font-semibold" dir="auto">
										{found.page?.name}
									</p>
									<p class="shrink-0 text-xs text-muted-foreground">{purpose(post)}</p>
									<Button
										variant="ghost"
										size="icon-sm"
										class="-me-1.5 [@media(pointer:coarse)]:size-11"
										aria-label={`${m.website_start_remove_post()}: ${purpose(post)}`}
										onclick={() => (post.removed = true)}
									>
										<ThemeIcon role="close" class="size-4" />
									</Button>
								</header>
								<Textarea
									bind:value={post.text}
									aria-label={purpose(post)}
									rows={2}
									dir="auto"
									unstyled
									class="-mx-2 field-sizing-content min-h-12 resize-none rounded-md border-0 bg-transparent px-2 py-1 text-base/6 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/40"
								/>
								<footer class="border-t pt-2.5 text-xs leading-5 text-muted-foreground">
									{#if post.verbatim}
										{m.website_start_own_words({ host: post.from || start.host })}
									{:else}
										<p class="line-clamp-2 wrap-anywhere" dir="auto">
											<bdi dir="ltr">{post.from || start.host}</bdi>: “{post.source}”
										</p>
									{/if}
								</footer>
							</article>
						{:else}
							<div
								class="min-h-36 rounded-lg border border-dashed bg-muted/40"
								aria-hidden="true"
								out:turn={{ index, face: 'blank', still }}
							></div>
						{/if}
					</li>
				{/if}
			{/each}
		</ol>
	{:else}
		<p class="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
			{m.website_start_no_text()}
		</p>
	{/if}
</section>
