<script lang="ts">
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import OverflowMenu from '#lib/components/overflow-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import {
		copyPublicationLink,
		duplicatePublicationAsDraft
	} from '#lib/publications/post-actions.ts';
	import RepeatPostDialog from '#lib/workflows/repeat-post-dialog.svelte';
	import { publicationDeleteKind, publicationMenuEntries } from '#lib/publications/post-menu.ts';
	import { writeClipboardText } from '#lib/clipboard.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { buildDeliveryReport } from '#lib/delivery-report.ts';
	import { formatSocialAccountName } from '#lib/utils.ts';
	import { afterNavigate, goto } from '$app/navigation';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onDestroy, untrack } from 'svelte';
	import { loadPublicationDetail } from '#lib/api/performance-cache.ts';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { Button } from '@openpost/ui/components/button';
	import PageContainer from '#lib/components/page-container.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PublicationReviewControl from '#lib/components/publication-review-control.svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { workspaceAccountsQueryOptions } from '@openpost/query-catalog';
	import { queryAPI } from '#lib/query/api.ts';
	import PublicationResults from '#lib/tracked-links/publication-results.svelte';
	import PublicationHistory from '#lib/components/publication-history.svelte';
	import ComposeTextPost from '#lib/components/compose-text-post.svelte';
	import { createComposerPublicationClient } from '#lib/composer/publication-client.ts';
	import * as Sheet from '@openpost/ui/components/sheet';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { followNewPostLink, newPostHref } from '#lib/new-post-link.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { publicationStatusLabel } from '#lib/publication-status.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { isConfinedApprover } from '#lib/app-navigation.ts';
	import { auth, type AuthIdentityToken } from '#lib/stores/auth.ts';
	import { openPostQueryKeys, postResultsQueryOptions } from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import { linkReportQuery } from '#lib/query/tracked-links.ts';
	import { analyticsQueryAPI } from '#lib/query/analytics.ts';
	import { PostCommands } from '../post-commands.svelte.ts';
	import { destinationState, failureRetryAt, postItem } from '../post-item.ts';
	import { momentLabel } from '../post-time.ts';
	import { departurePhase, dueAt } from '#lib/departures/departure.ts';
	import { departureHeading } from '#lib/departures/departure-heading.ts';
	import DepartureView from '#lib/departures/departure-view.svelte';
	import { departureQueryOptions, departures } from '#lib/departures/departures.svelte.ts';
	import PostComments from './post-comments.svelte';
	import PostDestinations from './post-destinations.svelte';
	import PostPreview from './post-preview.svelte';
	import {
		loadPublicationForWorkspace,
		PublicationWorkspaceMismatchError
	} from './publication-load';
	import {
		PublicationOperationScope,
		type PublicationOperation
	} from '../publication-operation-scope';

	type Publication = components['schemas']['PublicationResponse'];
	let repeatTarget = $state.raw<Publication | null>(null);
	let publication = $state.raw<Publication | null>(null);
	let hasLoaded = $state(false);
	let error = $state('');
	let dismissing = $state(false);
	let publicationRequestSequence = 0;
	let historyOpen = $state(false);
	let recoveryMessage = $state('');
	let recoveryFailed = $state(false);
	let copying = $state(false);
	let removeDialogOpen = $state(false);
	let pendingRemoval = $state.raw<Publication | null>(null);
	let copyError = $state('');
	let copyRequestKey = '';
	let recoveryRequestSequence = 0;
	let copyRequestSequence = 0;
	const operationScope = new PublicationOperationScope<AuthIdentityToken | undefined>();

	const publicationId = $derived(page.params.id);
	const initialWorkspaceId = $derived(page.url.searchParams.get('workspace_id'));
	const publicationWorkspaceId = $derived(
		initialWorkspaceId || workspaceCtx.currentWorkspace?.id || ''
	);
	const initialMediaIds = $derived(page.url.searchParams.getAll('media_id'));
	let now = $state(Date.now());
	/** Just sent and waiting for a worker. A post that is long overdue stays editable. */
	const leaving = $derived(
		publication?.status === 'scheduled' &&
			departurePhase(publication, now) === 'going' &&
			now - dueAt(publication) < 120_000
	);
	const readOnlyPublication = $derived(
		!workspaceCtx.currentWorkspace?.can_edit ||
			publication?.status === 'published' ||
			publication?.status === 'publishing' ||
			publication?.status === 'failed' ||
			leaving ||
			publication?.renditions?.some((rendition) => rendition.delivery !== undefined)
	);

	const accountsQuery = createQuery(() => ({
		...workspaceAccountsQueryOptions(queryAPI, publicationWorkspaceId),
		// A confined client cannot read the workspace's connected accounts.
		enabled: Boolean(publicationWorkspaceId) && !isConfinedApprover(workspaceCtx.currentWorkspace)
	}));
	const canEdit = $derived(Boolean(workspaceCtx.currentWorkspace?.can_edit));
	type Rendition = NonNullable<Publication['renditions']>[number];
	const byAccount = $derived(new Map(accountsQuery.data?.map((account) => [account.id, account])));
	function renditionAccount(rendition: Rendition) {
		return byAccount.get(rendition.social_account_id);
	}
	function renditionLabel(rendition: Rendition) {
		const account = renditionAccount(rendition);

		return (
			account?.alias ||
			formatSocialAccountName(account?.account_username, account?.platform ?? rendition.platform) ||
			undefined
		);
	}
	// Segments are canonical; the source text is only the fallback, so the same
	// words never appear twice.
	const postBlocks = $derived.by(() => {
		const segments = (publication?.segments ?? []).filter(
			(segment) => segment.body || segment.title
		);
		if (segments.length > 0)
			return segments.map((segment) => ({
				id: segment.id,
				title: segment.title,
				body: segment.body
			}));
		const source = publication?.source_text ?? '';
		return source ? [{ id: 'source', title: '', body: source }] : [];
	});

	// Reports exist only once something was delivered, and confined clients cannot read them.
	const resultsAvailable = $derived(
		!isConfinedApprover(workspaceCtx.currentWorkspace) &&
			Boolean(
				publication?.status === 'published' ||
				publication?.renditions?.some((rendition) => rendition.status === 'published')
			)
	);
	/** The Posts list's own retry and edit, so both places do exactly the same thing. */
	const commands = new PostCommands(({ publication: sent }) => {
		if (sent.id === publicationId && sent.workspace_id === publicationWorkspaceId)
			void loadPublication(sent.id, sent.workspace_id, true);
	});
	const post = $derived(publication && postItem(publication));
	const results = createQuery(() => ({
		...postResultsQueryOptions(analyticsQueryAPI, publicationWorkspaceId, publicationId ?? ''),
		enabled: resultsAvailable
	}));
	const report = createQuery(() => ({
		...linkReportQuery(publicationWorkspaceId, { publication_id: publicationId, days: 30 }),
		enabled: resultsAvailable
	}));

	const timeZone = $derived(
		workspaceCtx.settingsWorkspaceID === workspaceCtx.currentWorkspace?.id
			? workspaceCtx.settings.timezone || 'UTC'
			: 'UTC'
	);
	/** The outcome in a few words. The preview already shows what was written. */
	const headline = $derived.by(() => {
		if (!publication) return m.publication_detail_title();
		if (departing) return departureHeading(publication, now);
		if (publication.status !== 'failed') return publicationStatusLabel(publication.status);
		const destinations = publication.renditions ?? [];
		const live = destinations.filter((item) => destinationState(item) === 'live').length;
		const failed = destinations.filter((item) => destinationState(item) === 'failed');
		if (!live && failed.length && failed.every((item) => failureRetryAt(item, now)))
			return m.posts_will_retry();
		return live
			? m.post_outcome_partial({ count: live, total: destinations.length })
			: m.post_outcome_failed();
	});
	/** Created, planned and sent, in one line. A post sent on time says so once. */
	const life = $derived.by(() => {
		if (!publication) return '';
		const at = (value: string) => momentLabel(value, timeZone, now);
		const { created_at, scheduled_at, actual_run_at, status } = publication;
		const steps = [m.post_life_created({ time: at(created_at) })];
		const sent = ['published', 'failed'].includes(status) ? actual_run_at : '';
		if (scheduled_at && (!sent || at(scheduled_at) !== at(sent)))
			steps.push(m.post_life_scheduled({ time: at(scheduled_at) }));
		if (sent) {
			const time = at(sent);
			steps.push(resultsAvailable ? m.post_life_sent({ time }) : m.post_life_tried({ time }));
		}
		return steps.join(' · ');
	});
	const previewTime = $derived(
		publication && (publication.actual_run_at || publication.scheduled_at)
			? momentLabel(publication.actual_run_at || publication.scheduled_at || '', timeZone, now)
			: ''
	);
	const previewReady = $derived(!canEdit || accountsQuery.isSuccess || accountsQuery.isError);
	/** A post seen on its way out keeps that view for the rest of the visit, result included. */
	let departed = $state('');
	const departing = $derived(Boolean(publication) && departed === publication?.id);
	$effect(() => {
		if (!publication || !readOnlyPublication || publication.status === 'draft') return;
		if (!['going', 'retrying'].includes(departurePhase(publication, now))) {
			// Its page is open and says how it ended, so the shell's counter is done.
			if (departed !== publication.id) departures.forget(publication.id);
			return;
		}
		departed = publication.id;
		departures.follow(publication.id);
	});
	const departureQuery = createQuery(() => ({
		...departureQueryOptions(publicationWorkspaceId, departed),
		enabled: departing && departed === publicationId
	}));
	$effect(() => {
		const fresh = departureQuery.data;
		if (
			fresh &&
			departing &&
			fresh.id === publicationId &&
			fresh.workspace_id === publicationWorkspaceId
		)
			publication = fresh;
	});
	$effect(() => {
		const clock = setInterval(() => (now = Date.now()), 15_000);
		return () => clearInterval(clock);
	});
	// Back returns to the page this one was opened from, at the same tab and scroll position.
	let cameFrom = $state('');
	afterNavigate(({ from, shallow, type }) => {
		if (shallow && type === 'goto') return;
		cameFrom = from?.route.id ?? '';
	});
	const backLabel = $derived(
		!cameFrom || /\/(publications|calendar)$/.test(cameFrom) ? m.common_posts() : m.common_back()
	);
	function goBack(event: MouseEvent) {
		if (!cameFrom || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		history.back();
	}

	const hasPublishedLinks = $derived(
		[
			...postBlocks.map((block) => block.body),
			...(publication?.renditions ?? []).flatMap((rendition) => [
				rendition.body,
				...(rendition.segments ?? []).map((segment) => segment.body)
			])
		].some((text) => /https?:\/\//i.test(text))
	);

	async function copyDiagnosticReport() {
		const current = publication;
		if (!current) return;
		const operation = captureDetailOperation(current.id, current.workspace_id);
		try {
			await writeClipboardText(
				buildDeliveryReport(
					{
						id: current.id,
						created_at: current.created_at,
						scheduled_at: current.scheduled_at,
						destinations: current.renditions ?? []
					},
					(rendition) => renditionLabel(rendition) ?? rendition.platform
				)
			);
			if (!detailViewIsCurrent(operation)) return;
			recoveryFailed = false;
			recoveryMessage = m.activity_report_copied();
		} catch {
			if (!detailViewIsCurrent(operation)) return;
			recoveryFailed = true;
			recoveryMessage = m.activity_report_copy_failed();
		}
	}
	type DetailOperation = PublicationOperation<AuthIdentityToken | undefined>;

	async function removeLocalRecord(): Promise<DestructiveActionOutcome> {
		const target = pendingRemoval;
		if (!target) return { ok: false };
		const operation = captureDetailOperation(target.id, target.workspace_id);
		if (!canEdit || !detailViewIsCurrent(operation)) return { ok: false };
		try {
			await createComposerPublicationClient(target.workspace_id).delete(target.id, target.revision);
		} catch (cause) {
			return { ok: false, message: toUserMessage(cause, m.day_posts_delete_failed()) };
		}
		if (!detailViewIsCurrent(operation)) return { ok: true };
		ui.invalidatePublications(
			{ workspaceId: target.workspace_id, scopes: ['activity', 'calendar', 'drafts'] },
			{ immediate: true }
		);
		await goto(resolve('publications'));
		return {
			ok: true,
			successMessage:
				publicationDeleteKind(target, true) === 'delete'
					? m.common_post_deleted()
					: m.publication_remove_success()
		};
	}

	function captureDetailOperation(id: string, workspaceId: string): DetailOperation {
		return operationScope.capture(auth.captureIdentity(), workspaceId, id);
	}

	function actorIsCurrent(operation: DetailOperation) {
		return operationScope.actorIsCurrent(operation, (identity) => auth.isIdentityCurrent(identity));
	}

	function detailViewIsCurrent(operation: DetailOperation) {
		return operationScope.viewIsCurrent(operation, {
			workspaceId: publicationWorkspaceId,
			viewKey: publicationId ?? '',
			isIdentityCurrent: (identity) => auth.isIdentityCurrent(identity)
		});
	}

	function recoveryViewIsCurrent(operation: DetailOperation, requestSequence: number) {
		return requestSequence === recoveryRequestSequence && detailViewIsCurrent(operation);
	}

	function copyViewIsCurrent(operation: DetailOperation, requestSequence: number) {
		return requestSequence === copyRequestSequence && detailViewIsCurrent(operation);
	}

	function invalidatePublicationActivity(workspaceId: string) {
		ui.invalidatePublications(
			{ workspaceId, scopes: ['activity'], activities: ['failed', 'scheduled'] },
			{ immediate: true }
		);
	}

	async function reconcilePublicationRecovery(operation: DetailOperation) {
		if (!actorIsCurrent(operation)) return false;
		const queryKey = openPostQueryKeys.publications.detail(
			operation.workspaceId,
			operation.viewKey
		);
		await queryClient.cancelQueries({ queryKey, exact: true });
		if (!actorIsCurrent(operation)) return false;
		await queryClient.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
		if (!actorIsCurrent(operation)) return false;
		invalidatePublicationActivity(operation.workspaceId);
		return true;
	}

	async function loadPublication(id: string, workspaceId: string, force = false) {
		const requestSequence = ++publicationRequestSequence;
		const operation = captureDetailOperation(id, workspaceId);
		// A refresh keeps the post on screen; only a first visit shows the placeholder.
		if (!force) hasLoaded = false;
		error = '';
		try {
			if (!workspaceId) throw new Error(m.publication_edit_load_failed());
			const data = await loadPublicationForWorkspace(loadPublicationDetail, {
				publicationId: id,
				workspaceId,
				force,
				onWorkspaceMismatch: async () => {
					if (requestSequence === publicationRequestSequence && detailViewIsCurrent(operation)) {
						await goto(resolve('publications'));
					}
				}
			});
			if (requestSequence !== publicationRequestSequence || !detailViewIsCurrent(operation)) return;
			publication = data;
		} catch (err) {
			if (requestSequence !== publicationRequestSequence || !detailViewIsCurrent(operation)) return;
			// What is on screen is still the last known answer.
			if (force && publication?.id === id) return;
			error =
				err instanceof PublicationWorkspaceMismatchError
					? m.publication_edit_load_failed()
					: toUserMessage(err, m.publication_edit_load_failed());
			publication = null;
		} finally {
			if (requestSequence === publicationRequestSequence && detailViewIsCurrent(operation))
				hasLoaded = true;
		}
	}

	async function handleSuccess() {
		ui.triggerRefresh();
		await goto(resolve('/'));
	}

	async function reviewDestination(renditionID: string) {
		const accountID = publication?.renditions?.find(
			(rendition) => rendition.id === renditionID
		)?.social_account_id;
		await goto(
			resolve(
				accountID ? `/settings?tab=accounts&account_id=${accountID}` : '/settings?tab=accounts'
			)
		);
	}

	async function toggleFailureDismissal() {
		const currentPublication = publication;
		if (!currentPublication || currentPublication.status !== 'failed' || !canEdit || dismissing)
			return;
		dismissing = true;
		const operation = captureDetailOperation(
			currentPublication.id,
			currentPublication.workspace_id
		);
		const requestSequence = ++recoveryRequestSequence;
		const wasDismissed = Boolean(currentPublication.failure_dismissed_at);
		recoveryMessage = '';
		recoveryFailed = false;
		try {
			const response = wasDismissed
				? await client.DELETE('/publications/{id}/failure-dismissal', {
						params: { path: { id: currentPublication.id } }
					})
				: await client.POST('/publications/{id}/failure-dismissal', {
						params: { path: { id: currentPublication.id } }
					});
			if (response.error) throw new Error(m.activity_dismiss_failed_error());
			if (!(await reconcilePublicationRecovery(operation))) return;
			if (!recoveryViewIsCurrent(operation, requestSequence)) return;
			recoveryMessage = wasDismissed ? m.common_undo() : m.activity_dismissed_failed();
			await loadPublication(currentPublication.id, currentPublication.workspace_id, true);
		} catch {
			if (recoveryViewIsCurrent(operation, requestSequence)) {
				recoveryFailed = true;
				recoveryMessage = m.activity_dismiss_failed_error();
			}
		} finally {
			if (recoveryViewIsCurrent(operation, requestSequence)) dismissing = false;
		}
	}

	async function copyAsDraft() {
		const currentPublication = publication;
		if (!currentPublication || copying || commands.retrying.has(currentPublication.id)) return;
		const operation = captureDetailOperation(
			currentPublication.id,
			currentPublication.workspace_id
		);
		const requestSequence = ++copyRequestSequence;
		copying = true;
		copyError = '';
		// Reuse this key after an ambiguous response so a retry cannot create a second draft.
		copyRequestKey ||= crypto.randomUUID();
		try {
			const outcome = await duplicatePublicationAsDraft(currentPublication, {
				idempotencyKey: copyRequestKey,
				isCurrent: () => actorIsCurrent(operation)
			});
			if (outcome.status === 'failed') {
				if (copyViewIsCurrent(operation, requestSequence)) copyError = outcome.message;
				return;
			}
			if (outcome.status === 'stale' || !copyViewIsCurrent(operation, requestSequence)) return;
			await goto(resolve(`publications/${outcome.draft.id}`));
		} finally {
			if (copyViewIsCurrent(operation, requestSequence)) copying = false;
		}
	}

	const removalKind = $derived(
		pendingRemoval ? publicationDeleteKind(pendingRemoval, canEdit) : null
	);
	const menuEntries = $derived.by((): ObjectMenuEntry[] => {
		const current = publication;
		if (!current) return [];
		const extra: ObjectMenuEntry[] = [];
		if (current.status === 'failed') {
			extra.push({
				kind: 'item',
				id: 'copy-report',
				label: m.activity_copy_report(),
				icon: 'copy',
				run: () => void copyDiagnosticReport()
			});
			if (canEdit)
				extra.push({
					kind: 'item',
					id: 'toggle-dismissal',
					disabled: dismissing,
					reason: dismissing ? m.common_loading() : undefined,
					label: current.failure_dismissed_at ? m.common_undo() : m.common_dismiss(),
					icon: current.failure_dismissed_at ? 'refresh' : 'eye-off',
					run: () => void toggleFailureDismissal()
				});
		}
		extra.push({
			kind: 'item',
			id: 'history',
			label: m.common_version_history(),
			icon: 'history',
			run: () => (historyOpen = true)
		});
		return publicationMenuEntries(current, {
			canEdit,
			onRepeat: () => {
				repeatTarget = current;
			},
			onDuplicate: () => void copyAsDraft(),
			duplicating: copying || commands.retrying.has(current.id),
			onCopyLink: () => void copyPublicationLink(current),
			onDelete: () => {
				pendingRemoval = current;
				removeDialogOpen = true;
			},
			extra
		});
	});

	$effect(() => {
		const id = publicationId;
		const workspaceId = publicationWorkspaceId;
		void $auth.user?.id;
		untrack(() => {
			// SvelteKit reuses the page across IDs. Drop old controls before the next read.
			operationScope.supersedeView();
			commands.reset();
			publication = pendingRemoval = repeatTarget = null;
			historyOpen = removeDialogOpen = hasLoaded = false;
			departed = '';
			error = recoveryMessage = copyError = copyRequestKey = '';
			recoveryFailed = copying = dismissing = false;
			if (id && workspaceId) void loadPublication(id, workspaceId);
		});
	});

	onDestroy(() => {
		publicationRequestSequence += 1;
		recoveryRequestSequence += 1;
		copyRequestSequence += 1;
		commands.reset();
		operationScope.destroy();
	});
</script>

<svelte:head>
	<title>
		{publication
			? readOnlyPublication
				? m.publication_detail_title()
				: m.publication_edit_title()
			: m.publication_edit_loading_title()}
		- {m.common_openpost()}
	</title>
</svelte:head>

{#if !hasLoaded || (error && !publication) || (publication && readOnlyPublication)}
	<PageContainer
		title={hasLoaded ? headline : m.publication_edit_loading_title()}
		description={hasLoaded ? life : undefined}
		width="wide"
		headerActionLayout="inline"
		loading={!hasLoaded}
		loadingLayout="composer"
		loadingMessage={m.publication_edit_loading_title()}
	>
		{#snippet actions()}
			{#if publication?.review_state}
				<PublicationReviewControl
					workspaceId={publication.workspace_id}
					publicationId={publication.id}
					reviewState={publication.review_state}
					onChanged={(next) => {
						if (next.id === publicationId && next.workspace_id === publicationWorkspaceId)
							publication = next;
					}}
				/>
			{/if}
			<Button
				variant="ghost"
				size="sm"
				href={resolve('publications')}
				onclick={goBack}
				class="gap-1.5"
			>
				<ThemeIcon role="arrow-left" class="size-4" />
				<span class="max-sm:sr-only">{backLabel}</span>
			</Button>
			{#if publication}
				<OverflowMenu label={m.day_posts_actions()}>
					{#snippet items()}
						<ObjectMenuEntries kind="dropdown" entries={menuEntries} />
					{/snippet}
				</OverflowMenu>
			{/if}
		{/snippet}

		{#if error && !publication}
			<InlineNotice tone="error" message={error}>
				{#snippet actions()}
					<Button
						size="sm"
						onclick={() =>
							publicationId &&
							publicationWorkspaceId &&
							loadPublication(publicationId, publicationWorkspaceId)}
					>
						{m.common_retry()}
					</Button>
					<Button variant="outline" size="sm" onclick={() => goto(resolve('/'))}>
						{m.common_back()}
					</Button>
				{/snippet}
			</InlineNotice>
		{:else if publication}
			<div class="space-y-4">
				{#if recoveryMessage}
					<InlineNotice tone={recoveryFailed ? 'error' : 'info'} message={recoveryMessage} />
				{/if}
				{#if copyError}
					<InlineNotice tone="error" message={copyError} />
				{/if}
				{#if departing}
					<DepartureView
						publicationID={publication.id}
						workspaceId={publication.workspace_id}
						initial={publication}
						accounts={accountsQuery.data ?? []}
						{timeZone}
						{canEdit}
						titled
					>
						{#snippet next()}
							{#if canEdit}
								<Button
									href={newPostHref}
									onclick={(event: MouseEvent) => followNewPostLink(event)}
								>
									{m.common_new_post()}
								</Button>
							{/if}
						{/snippet}
					</DepartureView>
				{:else}
					<div class="post-columns">
						<div class="min-w-0 space-y-8">
							{#if publication.renditions?.length}
								<PostDestinations
									destinations={publication.renditions}
									measured={results.data ?? []}
									reported={report.data?.network ?? []}
									label={renditionLabel}
									avatarUrl={(rendition) => renditionAccount(rendition)?.account_avatar_url}
									{canEdit}
									{timeZone}
									{now}
									busy={copying || commands.retrying.has(publication.id)}
									onretry={(destination) => post && void commands.retry(post, [destination])}
									onedit={() => post && void commands.editCopy(post)}
								/>
							{/if}
							{#if resultsAvailable}
								{#key publication.id}
									<PostComments
										workspaceId={publication.workspace_id}
										publicationId={publication.id}
									/>
								{/key}
							{/if}
						</div>
						{#if publication.renditions?.length}
							{#if previewReady}
								<div class="post-shown min-w-0">
									<PostPreview
										{publication}
										accounts={accountsQuery.data ?? []}
										label={renditionLabel}
										time={previewTime}
									/>
								</div>
							{/if}
						{:else}
							<div class="post-shown min-w-0 space-y-4 wrap-anywhere">
								{#each postBlocks as block, index (block.id)}
									<div class={['max-w-prose', index > 0 && 'border-t pt-4']}>
										{#if block.title && block.title !== publication.title}
											<h2 class="font-semibold" dir="auto">
												{block.title}
											</h2>
										{/if}
										{#if block.body}
											<p class="leading-7 [overflow-wrap:anywhere] whitespace-pre-wrap" dir="auto">
												{block.body}
											</p>
										{/if}
									</div>
								{/each}
							</div>
						{/if}
						{#if resultsAvailable}
							<div class="post-clicks min-w-0 space-y-8 empty:hidden">
								{#key publication.id}
									<PublicationResults
										workspaceId={publication.workspace_id}
										publicationId={publication.id}
										hasLinks={hasPublishedLinks}
										accountLabel={(accountId) => {
											const rendition = publication?.renditions?.find(
												(item) => item.social_account_id === accountId
											);
											return rendition && renditionLabel(rendition);
										}}
										onreuse={canEdit ? copyAsDraft : undefined}
										reusing={copying}
									/>
								{/key}
							</div>
						{/if}
					</div>
				{/if}
			</div>
		{/if}
	</PageContainer>
{:else if publication}
	<div class="flex flex-1 flex-col overflow-hidden max-md:overflow-clip">
		{#if copyError}
			<div class="shrink-0 px-3 pt-2 sm:px-4">
				<InlineNotice tone="error" message={copyError} />
			</div>
		{/if}
		<ComposeTextPost
			initialPublication={publication}
			{initialWorkspaceId}
			{initialMediaIds}
			onSuccess={handleSuccess}
			onDeleted={handleSuccess}
			onOpenVersionHistory={() => (historyOpen = true)}
			onCopyAsDraft={publication.status === 'scheduled' ? copyAsDraft : undefined}
			copyingDraft={copying}
		/>
	</div>
{/if}

{#if publication}
	<Sheet.Root bind:open={historyOpen}>
		<Sheet.Content
			side="right"
			class="w-full! gap-0 overflow-hidden p-0 sm:max-w-lg! [&>button]:end-2 [&>button]:top-1.5 sm:[&>button]:top-3"
			data-testid="publication-history-drawer"
		>
			<Sheet.Header class="min-h-14 shrink-0 justify-center border-b px-4 py-3 pe-14 text-start">
				<Sheet.Title>{m.common_version_history()}</Sheet.Title>
			</Sheet.Header>
			<div
				class="min-h-0 flex-1 overflow-y-auto px-4 py-4"
				data-testid="publication-history-scroll"
			>
				<PublicationHistory
					publicationId={publication.id}
					workspaceId={publication.workspace_id}
					headingLevel={3}
					showHeading={false}
					onManualResolution={workspaceCtx.currentWorkspace?.can_edit
						? reviewDestination
						: undefined}
				/>
			</div>
		</Sheet.Content>
	</Sheet.Root>
{/if}

{#key publication?.id}
	<DestructiveConfirmDialog
		bind:open={removeDialogOpen}
		title={removalKind === 'delete'
			? m.day_posts_delete_confirm()
			: m.common_remove_from_openpost()}
		description={removalKind === 'delete'
			? m.day_posts_delete_body()
			: m.publication_remove_description()}
		confirmLabel={removalKind === 'delete' ? undefined : m.common_remove_from_openpost()}
		onConfirm={removeLocalRecord}
	/>
{/key}

{#if repeatTarget && canEdit && repeatTarget.workspace_id === workspaceCtx.currentWorkspace?.id}
	<RepeatPostDialog
		post={repeatTarget}
		onclose={() => {
			repeatTarget = null;
		}}
	/>
{/if}

<style>
	.post-columns {
		display: grid;
		gap: 2rem;
	}
	/* What happened reads first; the post stands beside it at the width networks print it. */
	@container (min-width: 52rem) {
		.post-columns {
			grid-template-columns: minmax(0, 1fr) minmax(20rem, 26rem);
			grid-template-rows: auto 1fr;
			align-items: start;
			gap: 2rem 3rem;
		}
		.post-shown {
			grid-column: 2;
			grid-row: 1 / span 2;
		}
		.post-clicks {
			grid-column: 1;
		}
	}
</style>
