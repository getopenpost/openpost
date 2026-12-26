<script lang="ts">
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import { createInfiniteQuery, createQuery } from '@tanstack/svelte-query';
	import {
		activityPublicationsInfiniteQueryOptions,
		postImportsInfiniteQueryOptions,
		publicationByVersionQueryOptions,
		type SocialAccount
	} from '@openpost/query-catalog';
	import { queryAPI } from '#lib/query/api.ts';
	import { postImportQueryAPI } from '#lib/query/post-imports.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import DestinationOptionCombobox from '#lib/components/destination-option-combobox.svelte';
	import { formatDateTime } from '#lib/relative-time.ts';
	import Choice from './choice.svelte';
	import { commentPostOption, commentPostOptions } from './comment-posts';
	import type { Source } from './api';
	import { m } from '#lib/paraglide/messages.js';
	import Disclosure from '#lib/components/disclosure.svelte';
	let {
		source,
		accounts,
		onchange,
		instagramOnly = false
	}: {
		source: Source;
		accounts: SocialAccount[];
		onchange: (source: Source) => void;
		instagramOnly?: boolean;
	} = $props();
	const ws = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const accountID = $derived(source.account_ids?.[0] ?? '');
	const eligible = $derived(
		accounts.filter(
			(account) => account.platform !== 'x' && (!instagramOnly || account.platform === 'instagram')
		)
	);
	const selected = $derived(accounts.find((account) => account.id === accountID));
	let search = $state('');
	const choosing = $derived(Boolean(ws && accountID && source.post_scope === 'selected'));
	const timeZone = $derived(workspaceCtx.settings.timezone);
	const published = createInfiniteQuery(() => ({
		...activityPublicationsInfiniteQueryOptions(queryAPI, ws, 'published', {
			limit: 50,
			search,
			accountId: accountID
		}),
		enabled: choosing
	}));
	const scheduled = createInfiniteQuery(() => ({
		...activityPublicationsInfiniteQueryOptions(queryAPI, ws, 'scheduled', {
			limit: 50,
			search,
			accountId: accountID
		}),
		enabled: choosing
	}));
	const imported = createInfiniteQuery(() => ({
		...postImportsInfiniteQueryOptions(postImportQueryAPI, ws, accountID),
		enabled: choosing && selected?.platform === 'instagram'
	}));
	const lists = $derived([scheduled, published, imported]);
	const chosenVersion = $derived(source.rendition_ids?.[0] ?? '');
	// The chosen post may be older than the pages loaded so far.
	const chosen = createQuery(() => ({
		...publicationByVersionQueryOptions(queryAPI, ws, chosenVersion),
		enabled: choosing && Boolean(chosenVersion)
	}));
	const importedOptions = $derived(
		(imported.data?.pages ?? [])
			.flatMap((page) => page.posts ?? [])
			.map((post) => ({
				value: `p:${post.external_id}`,
				label: (post.title || post.text || post.external_url).slice(0, 100),
				detail: formatDateTime(post.published_at, timeZone)
			}))
			.filter((option) => option.label.toLowerCase().includes(search.trim().toLowerCase()))
	);
	const value = $derived(
		chosenVersion ? `r:${chosenVersion}` : source.post_ids?.[0] ? `p:${source.post_ids[0]}` : ''
	);
	const chosenOption = $derived.by(() => {
		const version = chosen.data?.renditions?.find((item) => item.id === chosenVersion);
		return chosen.data && version ? commentPostOption(chosen.data, version, timeZone) : undefined;
	});
	const missing = $derived(Boolean(chosenVersion) && chosen.isSuccess && !chosenOption);
	const options = $derived.by(() => {
		const found = [
			...commentPostOptions(
				[scheduled, published].flatMap((list) =>
					(list.data?.pages ?? []).flatMap((page) => page.items)
				),
				accountID,
				timeZone
			),
			...importedOptions
		];
		return chosenOption && !search && !found.some((option) => option.value === value)
			? [chosenOption, ...found]
			: found;
	});
	const placeholder = $derived(
		missing || !value ? m.batch_select_post() : (chosenOption?.label ?? m.workflows_comment_post())
	);
</script>

<div class="space-y-4">
	<div class="space-y-2">
		<Label for="comment-account">{m.common_account()}</Label><Choice
			id="comment-account"
			value={accountID}
			options={[
				{ value: '', label: m.grow_account_placeholder() },
				...eligible.map((account) => ({
					value: account.id,
					label: `${account.account_username || account.platform} · ${account.platform}`
				}))
			]}
			onchange={(id) => {
				onchange({ ...source, account_ids: id ? [id] : [], rendition_ids: [], post_ids: [] });
			}}
		/>
	</div>
	{#if !eligible.length}
		<InlineNotice tone="info" message={m.workflows_comment_empty_accounts()} />
	{/if}
	<div class="space-y-2">
		<Label for="comment-scope">{m.workflows_comment_scope()}</Label><Choice
			id="comment-scope"
			value={source.post_scope ?? 'all'}
			options={[
				{ value: 'selected', label: m.workflows_comment_selected_posts() },
				{ value: 'all', label: m.workflows_comment_any_post() }
			]}
			onchange={(post_scope) =>
				onchange({
					...source,
					post_scope: post_scope as Source['post_scope'],
					rendition_ids: [],
					post_ids: []
				})}
		/>
	</div>
	{#if source.post_scope === 'selected'}
		<div class="space-y-2">
			<Label for="comment-post">{m.workflows_comment_post()}</Label>
			<DestinationOptionCombobox
				id="comment-post"
				{value}
				label={m.workflows_comment_post()}
				{placeholder}
				searchPlaceholder={m.common_search_posts()}
				emptyLabel={m.workflows_comment_no_posts()}
				loadingLabel={m.common_loading()}
				{options}
				disabled={!accountID}
				loading={lists.some((list) => list.isLoading)}
				onSearch={(next) => (search = next)}
				searchesElsewhere
				hasMore={lists.some((list) => list.hasNextPage)}
				loadMoreLabel={m.common_load_more()}
				onLoadMore={() => {
					for (const list of lists) if (list.hasNextPage) void list.fetchNextPage();
				}}
				error={lists.some((list) => list.isError) ? m.activity_failed_posts() : ''}
				retryLabel={m.common_retry()}
				onRetry={() => {
					for (const list of lists) if (list.isError) void list.refetch();
				}}
				onValueChange={(next) =>
					onchange({
						...source,
						rendition_ids: next.startsWith('r:') ? [next.slice(2)] : [],
						post_ids: next.startsWith('p:') ? [next.slice(2)] : []
					})}
			/>
			{#if missing}
				<InlineNotice tone="error" message={m.workflows_comment_post_gone()} />
			{:else if selected?.platform === 'instagram'}
				<p class="text-xs text-muted-foreground">{m.workflows_instagram_post_choices()}</p>
			{/if}
		</div>
	{/if}
	<div class="space-y-2">
		<Label for="comment-keywords">{m.workflows_comment_keywords()}</Label><Input
			id="comment-keywords"
			value={(source.keywords ?? []).join(', ')}
			onchange={(event) =>
				onchange({
					...source,
					keywords: event.currentTarget.value
						.split(',')
						.map((s) => s.trim())
						.filter(Boolean)
				})}
		/>
		<p class="text-xs text-muted-foreground">{m.workflows_comment_keywords_help()}</p>
	</div>
	<Disclosure summary={m.workflows_configure()} class="space-y-4">
		<div class="space-y-2">
			<Label for="comment-exclude">{m.workflows_comment_exclude()}</Label><Input
				id="comment-exclude"
				value={(source.excluded_keywords ?? []).join(', ')}
				onchange={(event) =>
					onchange({
						...source,
						excluded_keywords: event.currentTarget.value
							.split(',')
							.map((s) => s.trim())
							.filter(Boolean)
					})}
			/>
		</div>
		<div class="space-y-2">
			<Label for="comment-match">{m.workflows_comment_match()}</Label><Choice
				id="comment-match"
				value={source.match_mode ?? 'word'}
				options={[
					{ value: 'word', label: m.workflows_comment_word() },
					{ value: 'exact', label: m.workflows_comment_exact() },
					{ value: 'contains', label: m.workflows_contains() }
				]}
				onchange={(match_mode) =>
					onchange({ ...source, match_mode: match_mode as Source['match_mode'] })}
			/>
		</div>
		<div class="space-y-2">
			<Label for="comment-daily">{m.workflows_comment_daily_limit()}</Label><Input
				id="comment-daily"
				type="number"
				min={1}
				max={1000}
				value={source.daily_limit ?? 20}
				oninput={(event) => onchange({ ...source, daily_limit: Number(event.currentTarget.value) })}
			/>
		</div>
		<div class="space-y-2">
			<Label for="comment-priority">{m.workflows_comment_priority()}</Label><Input
				id="comment-priority"
				type="number"
				min={1}
				max={100}
				value={source.priority ?? 50}
				oninput={(event) => onchange({ ...source, priority: Number(event.currentTarget.value) })}
			/>
		</div>
		<SettingSwitch
			id="comment-top-level"
			label={m.workflows_comment_top_level()}
			checked={source.top_level_only ?? true}
			onCheckedChange={(top_level_only) => onchange({ ...source, top_level_only })}
		/>
	</Disclosure>
</div>
