<script lang="ts" module>
	export interface SentReply {
		text: string;
		jobId?: string;
		platform?: string;
		state: 'sending' | 'sent' | 'failed';
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { pop } from '@openpost/ui/motion';
	import type { components } from '#lib/api/types.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { commentReference } from '#lib/scratchpad/save-reference.ts';
	import EngagementAutomation, {
		canAutomateComment,
		commentAutomationLink
	} from '#lib/components/engagement-automation.svelte';
	import EngagementReview from '#lib/components/engagement-review.svelte';
	import type { CollectionIssue } from '#lib/components/inbox-collection-issues.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import CommentLabels from './comment-labels.svelte';
	import PostContext from './post-context.svelte';
	import ConversationHeader from '../conversation-header.svelte';
	import ReviewStars from '../review-stars.svelte';
	import ThreadBubble from '../thread-bubble.svelte';
	import { hasTimestamp } from '../inbox-shared.svelte.ts';
	import { unresolvedReplyReason, type UnresolvedReply } from './unresolved-reply.ts';

	type EngagementItem = components['schemas']['EngagementItem'];

	let {
		item,
		detail,
		author,
		account,
		postLinked,
		now,
		archived,
		canEdit,
		isAdmin,
		paused,
		busy,
		savingReference,
		sent,
		unresolved,
		issue,
		onback,
		ondone,
		onreopen,
		onfollowup,
		onarchive,
		onlike,
		onfilterpost,
		onclearspam,
		ondismisslabels,
		onsavereference,
		onprovider,
		onretry,
		onedit,
		noteLabel,
		onnote,
		person,
		reply
	}: {
		item: EngagementItem;
		/** The thread around it. It can arrive a moment after the item. */
		detail?: components['schemas']['EngagementDetail'];
		author: (item: EngagementItem) => string;
		account: string;
		/** Whether the post keeps its own way out to the network. */
		postLinked: boolean;
		now: number;
		archived: boolean;
		canEdit: boolean;
		isAdmin: boolean;
		/** Activity is off for every account, so nothing here can change. */
		paused: boolean;
		busy: boolean;
		savingReference: boolean;
		sent?: SentReply;
		/** The last reply, when it did not go out or was never confirmed. */
		unresolved?: UnresolvedReply;
		/** This account has stopped collecting, so the thread may be behind. */
		issue?: CollectionIssue;
		onback?: () => void;
		ondone: () => void;
		onreopen: () => void;
		onfollowup: () => void;
		onarchive: () => void;
		onlike: () => void;
		onfilterpost?: () => void;
		onclearspam: () => void;
		ondismisslabels: () => void;
		onsavereference: () => void;
		onprovider: (action: 'hide' | 'delete' | 'delete_reply') => void;
		/** Absent while this conversation cannot be answered. */
		onretry?: () => void;
		onedit?: () => void;
		/** Absent when nobody can be told apart here, or this person only reads. */
		noteLabel?: string;
		onnote: () => void;
		/** Who they are to the workspace, above what they wrote. */
		person: Snippet;
		reply: Snippet;
	} = $props();

	const name = $derived(author(item));
	const deleted = $derived(hasTimestamp(item.deleted_at));
	const followUp = $derived(hasTimestamp(item.follow_up_at));
	const replied = $derived(hasTimestamp(item.replied_at));
	const parents = $derived((detail?.parents ?? []).toReversed());
	const replies = $derived(detail?.replies ?? []);
	const crowd = $derived(parents.length > 0 || replies.length > 0);
	const likeable = $derived(
		!deleted && ((item.can_like && !item.liked) || (item.can_unlike && item.liked))
	);
	const labelled = $derived(
		item.triage &&
			!item.triage.suspected_spam &&
			(item.triage.needs_reply || (item.triage.intent && item.triage.intent !== 'other'))
	);
	const time = (entry: EngagementItem) => entry.remote_created_at || entry.created_at;

	/** Opens at the words that wait, below whatever came before them. */
	function startAtItem(viewport: HTMLElement) {
		const target = viewport.querySelector<HTMLElement>('[data-engagement-id]');
		if (!target || !parents.length) return;
		viewport.scrollTop = Math.max(0, target.offsetTop - viewport.clientHeight / 3);
	}
</script>

<ConversationHeader
	{name}
	handle={item.author_handle}
	platform={item.platform}
	avatarUrl={item.author_avatar_url}
	waiting={!hasTimestamp(item.read_at)}
	disabled={paused || !canEdit}
	{onback}
	{ondone}
	{onreopen}
>
	{#snippet actions()}
		<Button
			variant="ghost"
			size="icon-sm"
			class="max-md:hidden"
			aria-label={followUp ? m.engagement_follow_up_clear() : m.engagement_follow_up_flag()}
			aria-keyshortcuts="f"
			aria-pressed={followUp}
			title={followUp ? m.engagement_follow_up_clear() : m.engagement_follow_up_flag()}
			disabled={paused || !canEdit}
			data-testid={`engagement-follow-up-${item.id}`}
			onclick={(event) => {
				if (!followUp) pop(event.currentTarget.firstElementChild);
				onfollowup();
			}}
		>
			<ThemeIcon role="time" class={followUp ? 'size-4 text-primary' : 'size-4'} />
		</Button>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						variant="ghost"
						size="icon-sm"
						class="[@media(pointer:coarse)]:size-11"
						aria-label={m.engagement_more_item_actions({ author: name })}
					>
						<ThemeIcon role="more-horizontal" class="size-4" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="end" class="w-56">
				<!-- On a phone the name needs the room; a swipe on the row does this too. -->
				<DropdownMenu.Item class="md:hidden" disabled={paused || !canEdit} onSelect={onfollowup}>
					<ThemeIcon role="time" class="size-4" />
					{followUp ? m.engagement_follow_up_clear() : m.engagement_follow_up_flag()}
				</DropdownMenu.Item>
				<DropdownMenu.Item disabled={paused || !canEdit} onSelect={onarchive}>
					<ThemeIcon role={archived ? 'inbox' : 'archive'} class="size-4" />
					{archived ? m.common_restore() : m.engagement_archive()}
				</DropdownMenu.Item>
				{#if canEdit && labelled}
					<DropdownMenu.Item
						disabled={busy}
						reason={busy ? m.common_saving() : undefined}
						onSelect={ondismisslabels}
					>
						<ThemeIcon role="tag" class="size-4" />{m.engagement_triage_dismiss()}
					</DropdownMenu.Item>
				{/if}
				{#if noteLabel}
					<DropdownMenu.Item onSelect={onnote}>
						<ThemeIcon role="edit" class="size-4" />{noteLabel}
					</DropdownMenu.Item>
				{/if}
				{#if canEdit && commentReference(item.workspace_id, item)}
					<DropdownMenu.Item
						disabled={savingReference}
						reason={savingReference ? m.common_saving() : undefined}
						onSelect={onsavereference}
						data-testid={`engagement-save-reference-${item.id}`}
					>
						<ThemeIcon role="idea" class="size-4" />{m.create_follow_save_comment()}
					</DropdownMenu.Item>
				{/if}
				{#if canAutomateComment(item) && isAdmin}
					<DropdownMenu.Item>
						{#snippet child({ props })}
							<a {...props} href={commentAutomationLink(item)}>
								<ThemeIcon role="repeat" class="size-4" />{m.workflows_comment_automate()}
							</a>
						{/snippet}
					</DropdownMenu.Item>
				{/if}
				{#if !deleted && ((item.can_hide && !item.hidden) || item.can_delete_reply || item.can_delete)}
					<DropdownMenu.Separator />
				{/if}
				{#if item.can_hide && !item.hidden && !deleted}
					<DropdownMenu.Item disabled={busy} onSelect={() => onprovider('hide')}>
						<ThemeIcon role="eye-off" class="size-4" />{m.common_hide()}
					</DropdownMenu.Item>
				{/if}
				{#if item.can_delete_reply && !deleted}
					<DropdownMenu.Item
						variant="destructive"
						disabled={item.reply_operation_state === 'active' || busy}
						onSelect={() => onprovider('delete_reply')}
					>
						<ThemeIcon role="delete" class="size-4" />{m.engagement_remove_owner_reply()}
					</DropdownMenu.Item>
				{/if}
				{#if item.can_delete && !deleted}
					<DropdownMenu.Item variant="destructive" onSelect={() => onprovider('delete')}>
						<ThemeIcon role="delete" class="size-4" />{m.engagement_delete({
							platform: getPlatformName(item.platform)
						})}
					</DropdownMenu.Item>
				{/if}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	{/snippet}
</ConversationHeader>
{@render person()}

<div
	class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 md:px-4"
	{@attach startAtItem}
>
	<div class="space-y-4">
		{#if issue}
			<InlineNotice tone="warning" size="compact" message={issue.title}>
				{#snippet actions()}
					{#if issue.action}
						<Button
							href={issue.action.href}
							onclick={issue.action.onclick}
							disabled={issue.action.disabled}
							variant="outline"
							size="sm">{issue.action.label}</Button
						>
					{/if}
				{/snippet}
			</InlineNotice>
		{/if}
		<PostContext {item} {account} linked={postLinked} onfilter={onfilterpost} />
		{#each parents as parent (parent.id)}
			<ThreadBubble
				ours={parent.is_ours}
				quiet
				author={parent.is_ours ? undefined : author(parent)}
				body={hasTimestamp(parent.deleted_at) ? '' : parent.body}
				placeholder={m.engagement_deleted_item()}
				attachments={parent.attachments ?? []}
				time={time(parent)}
				{now}
			/>
		{/each}
		<div data-engagement-id={item.id} data-unread={!hasTimestamp(item.read_at)}>
			{#if item.subject?.review?.stars}
				<ReviewStars stars={item.subject.review.stars} class="mb-2 text-xl leading-none" />
			{/if}
			<ThreadBubble
				author={crowd ? name : undefined}
				body={deleted ? '' : item.body}
				placeholder={deleted
					? m.engagement_deleted_item()
					: item.kind === 'review'
						? m.engagement_rating_only()
						: m.engagement_empty_reply_content()}
				attachments={deleted ? [] : (item.attachments ?? [])}
				time={time(item)}
				{now}
				status={hasTimestamp(item.edited_at) && !deleted ? m.engagement_edited() : undefined}
			>
				{#if likeable || item.triage}
					<div class="flex flex-wrap items-center gap-x-2">
						{#if likeable}
							<Button
								variant="ghost"
								size="icon-sm"
								class="[@media(pointer:coarse)]:size-11"
								aria-pressed={item.liked}
								aria-label={item.liked ? m.engagement_unlike() : m.engagement_like()}
								disabled={busy}
								onclick={(event) => {
									if (!item.liked) pop(event.currentTarget.firstElementChild);
									onlike();
								}}
							>
								<ThemeIcon
									role="favorite"
									class={item.liked ? 'size-4 fill-current text-primary' : 'size-4'}
								/>
							</Button>
						{/if}
						{#if item.triage && !deleted}
							<CommentLabels
								triage={item.triage}
								{busy}
								onclear={canEdit ? onclearspam : undefined}
							/>
						{/if}
					</div>
				{/if}
			</ThreadBubble>
			{#if item.kind === 'comment'}<EngagementAutomation {item} />{/if}
			{#if item.kind === 'review'}<EngagementReview {item} />{/if}
		</div>
		{#each replies as entry (entry.id)}
			<ThreadBubble
				ours={entry.is_ours}
				author={entry.is_ours ? undefined : author(entry)}
				body={hasTimestamp(entry.deleted_at) ? '' : entry.body}
				placeholder={m.engagement_deleted_item()}
				attachments={entry.attachments ?? []}
				time={time(entry)}
				{now}
			/>
		{/each}
		{#if sent || replied}
			<div data-testid="engagement-reply-state">
				<ThreadBubble
					ours
					body={sent?.text}
					{now}
					time={replied && sent?.state !== 'sending' ? item.replied_at : undefined}
					failed={sent?.state === 'failed'}
					status={sent?.state === 'failed'
						? m.activity_status_failed()
						: sent?.state === 'sending'
							? m.engagement_reply_sending({ account })
							: m.engagement_replied()}
				/>
			</div>
		{/if}
		{#if unresolved}
			{@const unconfirmed = unresolved.state === 'unconfirmed'}
			{@const reason = unresolvedReplyReason(unresolved, item.platform)}
			<div data-testid="engagement-unresolved-reply">
				<ThreadBubble
					ours
					body={unresolved.body}
					time={unresolved.attempted_at}
					{now}
					failed
					{unconfirmed}
					status={unconfirmed ? reason : m.messages_not_sent()}
				>
					<div class={['flex w-full flex-wrap justify-end gap-2', unconfirmed && 'mt-2']}>
						{#if !unconfirmed}
							<p class="w-full px-1 text-end text-xs text-muted-foreground">{reason}</p>
						{/if}
						{#if unconfirmed && item.provider_post_url}
							<Button
								href={item.provider_post_url}
								target="_blank"
								rel="noreferrer"
								variant="outline"
								size="sm"
							>
								<ThemeIcon role="external-link" class="size-4" />
								{m.engagement_open_provider({ platform: getPlatformName(item.platform) })}
							</Button>
						{/if}
						{#if onedit}
							<Button variant="outline" size="sm" disabled={busy} onclick={onedit}
								>{m.common_edit()}</Button
							>
						{/if}
						{#if onretry && !unconfirmed}
							<Button variant="outline" size="sm" disabled={busy} onclick={onretry}
								>{m.common_retry()}</Button
							>
						{/if}
					</div>
				</ThreadBubble>
			</div>
		{/if}
	</div>
</div>

{@render reply()}
