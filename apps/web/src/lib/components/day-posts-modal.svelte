<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import * as Sheet from '#lib/components/ui/sheet/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import OverflowMenu from '#lib/components/overflow-menu.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import PageLoading from '#lib/components/page-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import { client, type SocialAccount } from '#lib/api/client.ts';
	import { loadWorkspaceAccounts } from '#lib/api/performance-cache.ts';
	import { openPostQueryKeys, schedulingPublicationsQueryOptions } from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { activityBucketForStatus } from '#lib/publication-invalidation.ts';
	import { mediaUsageStatusLabel } from '#lib/media-presentation.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import type { components } from '#lib/api/types.js';
	import { publicationCalendarOccurrence } from '#lib/publication-calendar.ts';
	import { workspaceClock } from '#lib/components/compose/schedule-timezone.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { CalendarDate, type DateValue } from '@internationalized/date';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { formatClockTime } from '#lib/relative-time.ts';
	import { formatSocialAccountName, getStatusColor } from '#lib/utils.ts';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { requestDestructiveAction } from '#lib/destructive-action.ts';

	type Publication = components['schemas']['PublicationResponse'];

	let posts = $state.raw<Publication[]>([]);
	let accountById = $state<Record<string, SocialAccount>>({});
	let loading = $state(false);
	let error = $state('');
	let open = $state(false);
	let deleteDialogOpen = $state(false);
	let postToDelete = $state.raw<Publication | null>(null);
	let deleteReturnFocus = $state<HTMLElement | null>(null);
	let loadRequestSequence = 0;
	let postsWorkspaceId = '';
	let postsDataReady = $state(false);
	let deleteMutationContext = '';
	let deleteMutationSequence = 0;

	interface DayPostsDeleteView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceId: string;
		readonly date: string;
		readonly post: Publication;
		readonly returnFocus: HTMLElement | null;
	}

	const currentDate = $derived<DateValue | undefined>(ui.dayPostsDate);
	const dateStr = $derived(currentDate ? currentDate.toString() : '');
	const currentWorkspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const viewerTimeZone = $derived(
		workspaceCtx.settingsWorkspaceID === currentWorkspaceId
			? workspaceCtx.settings.timezone || 'UTC'
			: 'UTC'
	);
	const isFutureDay = $derived.by(() => {
		if (!currentDate) return false;
		return currentDate.compare(workspaceClock(viewerTimeZone).date) >= 0;
	});
	const formattedDate = $derived.by(() => {
		if (!currentDate) return '';
		return currentDate.toDate(viewerTimeZone).toLocaleDateString(getLocaleTag(), {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			timeZone: viewerTimeZone
		});
	});

	$effect(() => {
		open = ui.isDayPostsOpen;
		if (open && dateStr && currentWorkspaceId) {
			void loadPosts(dateStr, currentWorkspaceId);
		}
	});

	$effect(() => {
		const context = `${ui.isDayPostsOpen ? 'open' : 'closed'}:${currentWorkspaceId}:${dateStr}`;
		if (context === deleteMutationContext) return;
		deleteMutationContext = context;
		deleteMutationSequence += 1;
		deleteDialogOpen = false;
		postToDelete = null;
	});

	function handleOpenChange(isOpen: boolean) {
		open = isOpen;
		if (!isOpen) {
			loadRequestSequence++;
			deleteMutationSequence++;
			loading = false;
			deleteDialogOpen = false;
			postToDelete = null;
			ui.closeDayPosts();
		}
	}

	function captureDayPostsDeleteView(post: Publication): DayPostsDeleteView | undefined {
		if (!ui.isDayPostsOpen || !dateStr || post.workspace_id !== currentWorkspaceId)
			return undefined;
		return {
			session: captureQueryMutationSession(),
			sequence: ++deleteMutationSequence,
			workspaceId: currentWorkspaceId,
			date: dateStr,
			post,
			returnFocus: deleteReturnFocus
		};
	}

	function dayPostsDeleteViewIsCurrent(view: DayPostsDeleteView) {
		return (
			view.sequence === deleteMutationSequence &&
			ui.isDayPostsOpen &&
			currentWorkspaceId === view.workspaceId &&
			dateStr === view.date &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	async function loadPosts(date: string, workspaceId = currentWorkspaceId, force = false) {
		if (!workspaceId) return;
		if (workspaceId !== currentWorkspaceId) return;
		if (postsWorkspaceId !== workspaceId) {
			posts = [];
			accountById = {};
			postsWorkspaceId = workspaceId;
			postsDataReady = false;
		}
		const requestSequence = ++loadRequestSequence;
		const isCurrentRequest = () =>
			requestSequence === loadRequestSequence &&
			ui.isDayPostsOpen &&
			dateStr === date &&
			(workspaceCtx.currentWorkspace?.id ?? '') === workspaceId;
		loading = true;
		error = '';
		try {
			const range = publicationDayRange();
			if (!range) return;
			const options = schedulingPublicationsQueryOptions(schedulingQueryAPI, workspaceId, {
				calendarFrom: range.from,
				calendarBefore: range.before,
				limit: 200,
				allPages: true
			});
			const cached = queryClient.getQueryData<Publication[]>(options.queryKey);
			if (cached !== undefined && isCurrentRequest()) {
				posts = sortedPosts(cached);
				postsDataReady = true;
			}
			const accountsRequest = loadWorkspaceAccounts(workspaceId, force).then(
				(accounts) => Object.fromEntries(accounts.map((account) => [account.id, account] as const)),
				(): Record<string, SocialAccount> => ({})
			);
			if (force) {
				await queryClient.invalidateQueries({
					queryKey: options.queryKey,
					exact: true,
					refetchType: 'none'
				});
			}
			const publications = await queryClient.query(options);
			if (!isCurrentRequest()) return;
			posts = sortedPosts(publications);
			postsDataReady = true;
			const resolvedAccounts = await accountsRequest;
			if (!isCurrentRequest()) return;
			accountById = resolvedAccounts;
		} catch (cause) {
			if (!isCurrentRequest()) return;
			error = cause instanceof Error ? cause.message : m.day_posts_load_failed();
		} finally {
			if (isCurrentRequest()) loading = false;
		}
	}

	function sortedPosts(publications: Publication[]) {
		return publications.toSorted(
			(a, b) =>
				new Date(publicationOccurrence(a)).getTime() - new Date(publicationOccurrence(b)).getTime()
		);
	}

	function getTime(value: string) {
		return formatClockTime(value, viewerTimeZone);
	}

	function publicationDayRange() {
		if (!currentDate) return null;
		const date = new CalendarDate(currentDate.year, currentDate.month, currentDate.day);
		return {
			from: date.toDate(viewerTimeZone).toISOString(),
			before: date.add({ days: 1 }).toDate(viewerTimeZone).toISOString()
		};
	}

	function publicationOccurrence(publication: Publication) {
		return publicationCalendarOccurrence(publication) || publication.updated_at;
	}

	function postExcerpt(post: Publication) {
		const text =
			post.source_text.trim() ||
			post.segments?.find((segment) => segment.body.trim())?.body.trim() ||
			post.title.trim() ||
			m.calendar_untitled_publication();
		return text.length > 100 ? `${text.slice(0, 100).trim()}…` : text;
	}

	function canDeletePublication(publication: Publication) {
		const role = workspaceCtx.currentWorkspace?.role;
		return (
			(role === 'admin' || role === 'editor') &&
			['draft', 'scheduled', 'failed'].includes(publication.status)
		);
	}

	function statusLabel(status: string) {
		return mediaUsageStatusLabel(status);
	}

	function handleNewPost() {
		ui.closeDayPosts();
		const params = new URLSearchParams();
		if (dateStr) params.set('date', dateStr);
		if (workspaceCtx.currentWorkspace?.id)
			params.set('workspace_id', workspaceCtx.currentWorkspace.id);
		const target = `/?${params.toString()}`;
		goto(resolveAppPath(target));
	}

	function handleEdit(post: Publication) {
		ui.closeDayPosts();
		const href = `/publications/${encodeURIComponent(post.id)}`;
		goto(resolveAppPath(href));
	}

	function requestDelete(event: MouseEvent, post: Publication) {
		postToDelete = post;
		return requestDestructiveAction(
			{ shiftKey: event.shiftKey && post.status === 'draft' },
			() => (deleteDialogOpen = true),
			handleDelete
		);
	}

	async function handleDelete(): Promise<DestructiveActionOutcome> {
		const post = postToDelete;
		if (!post) return { ok: false };
		const view = captureDayPostsDeleteView(post);
		if (!view) return { ok: false };
		try {
			const { error: responseError, response } = await client.DELETE('/publications/{id}', {
				params: {
					path: { id: view.post.id },
					query: { confirm: true, expected_revision: view.post.revision }
				}
			});
			settleQueryMutationSession(view.session, response);
			if (responseError) throw new Error(responseError.detail || m.day_posts_delete_failed());
			const detailKey = openPostQueryKeys.publications.detail(view.workspaceId, view.post.id);
			const listKey = openPostQueryKeys.publications.list(view.workspaceId);
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				cancel: [{ queryKey: detailKey, exact: true }, { queryKey: listKey }],
				reconcile: () => queryClient.removeQueries({ queryKey: detailKey, exact: true }),
				invalidate: [{ queryKey: listKey, refetchType: 'none' }]
			});
			if (!reconciled) return { ok: false };
			ui.triggerRefresh({
				workspaceId: view.workspaceId,
				scopes: ['activity', 'calendar', 'drafts'],
				dateKeys: [view.date],
				activities: [activityBucketForStatus(view.post.status, view.post.scheduled_at)]
			});
			if (!dayPostsDeleteViewIsCurrent(view)) return { ok: false };
			await loadPosts(view.date, view.workspaceId);
			if (!dayPostsDeleteViewIsCurrent(view)) return { ok: false };
			postToDelete = null;
			return {
				ok: true,
				successMessage: m.day_posts_delete_success(),
				returnFocus: view.returnFocus
			};
		} catch (cause) {
			if (!dayPostsDeleteViewIsCurrent(view)) return { ok: false };
			return {
				ok: false,
				message: cause instanceof Error ? cause.message : m.day_posts_delete_failed()
			};
		}
	}
</script>

<Sheet.Root {open} onOpenChange={handleOpenChange}>
	<Sheet.Content side="right" class="w-full! p-0 sm:max-w-lg!" data-testid="day-posts-drawer">
		<Sheet.Header class="border-b px-4 py-4 pe-14 sm:px-5">
			<div class="flex items-center justify-between gap-3">
				<div bind:this={deleteReturnFocus} tabindex="-1" class="min-w-0 outline-none">
					<Sheet.Title class="truncate text-base font-semibold">{formattedDate}</Sheet.Title>
					<Sheet.Description class="mt-1 text-sm">
						{m.calendar_day_posts_summary({ count: posts.length })}
					</Sheet.Description>
				</div>
				{#if isFutureDay}
					<Button size="sm" onclick={handleNewPost}>
						<ThemeIcon role="add" class="me-1.5 size-4" />
						{m.day_posts_new_for_day()}
					</Button>
				{/if}
			</div>
		</Sheet.Header>

		<div class="min-h-0 flex-1 overflow-y-auto px-4 py-2 sm:px-5">
			{#if loading && !postsDataReady}
				<PageLoading layout="list" label={m.common_loading()} items={3} />
			{:else if error && !postsDataReady}
				<InlineNotice tone="error" message={error} class="my-4">
					{#snippet actions()}
						<Button
							variant="outline"
							size="sm"
							onclick={() => loadPosts(dateStr, currentWorkspaceId, true)}
						>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{:else if posts.length === 0}
				{#if loading}
					<span class="sr-only" role="status">{m.common_loading()}</span>
				{/if}
				{#if error}
					<InlineNotice tone="error" message={error} class="my-4">
						{#snippet actions()}
							<Button
								variant="outline"
								size="sm"
								onclick={() => loadPosts(dateStr, currentWorkspaceId, true)}
							>
								{m.common_retry()}
							</Button>
						{/snippet}
					</InlineNotice>
				{/if}
				<EmptyState
					themeIconRole="calendar"
					title={m.day_posts_empty()}
					actionLabel={isFutureDay ? m.day_posts_new_for_day() : undefined}
					onAction={isFutureDay ? handleNewPost : undefined}
					headingLevel={3}
					size="sm"
					variant="muted"
				/>
			{:else}
				{#if loading}
					<span class="sr-only" role="status">{m.common_loading()}</span>
				{/if}
				{#if error}
					<InlineNotice tone="error" message={error} class="my-4">
						{#snippet actions()}
							<Button
								variant="outline"
								size="sm"
								onclick={() => loadPosts(dateStr, currentWorkspaceId, true)}
							>
								{m.common_retry()}
							</Button>
						{/snippet}
					</InlineNotice>
				{/if}
				<div class="divide-y">
					{#each posts as post (post.id)}
						{@const destinations = post.renditions ?? []}
						{@const visibleDestinations = destinations.slice(0, 5)}
						{@const hiddenDestinationCount = Math.max(0, destinations.length - 5)}
						<article class="flex items-start gap-3 py-4">
							<time
								class="w-12 shrink-0 pt-0.5 font-mono text-xs font-medium text-muted-foreground"
							>
								{getTime(publicationOccurrence(post))}
							</time>
							<button
								type="button"
								class="min-w-0 flex-1 text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
								onclick={() => handleEdit(post)}
							>
								<p class="line-clamp-2 text-sm leading-6">{postExcerpt(post)}</p>
								<div class="mt-2 flex flex-wrap items-center gap-2">
									<span
										class={[
											'rounded-sm px-1.5 py-0.5 text-xs font-medium capitalize',
											getStatusColor(post.status)
										]}>{statusLabel(post.status)}</span
									>
									{#if destinations.length > 0}
										<span
											class="flex items-center -space-x-1"
											role="img"
											aria-label={m.day_posts_destination_count({ count: destinations.length })}
											data-testid="day-post-destinations"
										>
											{#each visibleDestinations as destination (destination.social_account_id)}
												{@const account = accountById[destination.social_account_id]}
												{@const destinationName =
													(account &&
														(formatSocialAccountName(
															account.account_username,
															account.platform,
															account.alias
														) ||
															account.slug)) ||
													destination.platform}
												<Tip label={destinationName}>
													{#snippet trigger(tipProps)}
														<span
															{...tipProps}
															tabindex="-1"
															class="inline-flex shrink-0 items-center gap-1"
														>
															<SocialAccountAvatar
																name={destinationName}
																platform={destination.platform}
																avatarUrl={account?.account_avatar_url ?? ''}
																size="sm"
															/>
															{#if destination.platform === 'youtube'}
																<span class="text-xs text-muted-foreground">YouTube</span>
															{/if}
														</span>
													{/snippet}
												</Tip>
											{/each}
											{#if hiddenDestinationCount > 0}
												<span
													class="flex size-6 items-center justify-center rounded-full border border-border bg-muted text-xs font-medium text-muted-foreground ring-2 ring-background"
												>
													+{hiddenDestinationCount}
												</span>
											{/if}
										</span>
									{/if}
								</div>
							</button>
							<OverflowMenu label={m.day_posts_actions()}>
								{#snippet items()}
									<DropdownMenu.Item onclick={() => handleEdit(post)}
										><ThemeIcon role="edit" class="me-2 size-4" />{canDeletePublication(post)
											? m.day_posts_edit_in_composer()
											: m.activity_view_details()}</DropdownMenu.Item
									>
									{#if canDeletePublication(post)}
										<DropdownMenu.Separator />
										<DropdownMenu.Item
											class="text-destructive"
											onclick={(event) => requestDelete(event, post)}
											><ThemeIcon
												role="delete"
												class="me-2 size-4"
											/>{m.day_posts_delete_action()}</DropdownMenu.Item
										>
									{/if}
								{/snippet}
							</OverflowMenu>
						</article>
					{/each}
				</div>
			{/if}
		</div>
	</Sheet.Content>
</Sheet.Root>

<DestructiveConfirmDialog
	bind:open={deleteDialogOpen}
	title={m.day_posts_delete_confirm()}
	description={m.day_posts_delete_body()}
	onConfirm={handleDelete}
/>
