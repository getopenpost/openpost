<script lang="ts">
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { formatRelativeTime, formatDateTime } from '#lib/relative-time.ts';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { untrack } from 'svelte';
	import { client } from '#lib/api/client.ts';
	import { hashKey } from '@tanstack/svelte-query';
	import {
		openPostQueryKeys,
		schedulingPublicationsQueryOptions,
		schedulingQueryKeys
	} from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { prefetchDraftComposerData } from '#lib/api/performance-cache.ts';
	import type { components } from '#lib/api/types.js';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { UserFacingError, toUserMessage } from '#lib/errors.ts';
	import { auth } from '#lib/stores/auth.ts';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { publicationView } from '#lib/stores/publication-view.svelte.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { publicationInvalidationForWorkspace } from '#lib/publication-invalidation.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { requestDestructiveAction } from '#lib/destructive-action.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { draftDrag } from '#lib/calendar/draft-drag.svelte.ts';
	import { DRAFT_DRAG_TYPE, type PlannableDraft } from '#lib/calendar/draft-plan.ts';

	let { onNavigate }: { onNavigate: (href: string) => void } = $props();

	type Publication = components['schemas']['PublicationResponse'];
	type PlannerDraft = {
		id: string;
		revision: number;
		href: string;
		title: string;
		isThread: boolean;
		postCount: number;
		hasMedia: boolean;
		createdAt: string;
		scheduledAt: string;
	};

	// A draft started in the composer takes its address through a shallow navigation.
	const openPath = $derived((page.shallow?.url ?? page.url).pathname);
	let drafts = $state.raw<PlannerDraft[]>([]);
	let draftsError = $state('');
	let deleteDraftDialogOpen = $state(false);
	const deleteDraftDialogPart = new OnDemand(
		() => import('#lib/components/destructive-confirm-dialog.svelte'),
		() => deleteDraftDialogOpen,
		() => (deleteDraftDialogOpen = false)
	);
	let draftPendingDelete = $state<PlannerDraft | null>(null);
	let deletingDraftId = $state('');
	let draftDeleteReturnFocus = $state<HTMLElement | null>(null);
	let draftMutationSequence = 0;
	let draftsRequest = 0;
	let handledInvalidationRevision = 0;
	let draftsWorkspaceId = '';

	interface DraftDeleteView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceId: string;
		readonly draft: PlannerDraft;
	}
	/** One id at a time: opened from Shift+F10 / the ContextMenu key on a focused row. */
	let draftMenuOpenId = $state('');
	let planDialogOpen = $state(false);
	const planDialogPart = new OnDemand(
		() => import('#lib/calendar/plan-draft-dialog.svelte'),
		() => planDialogOpen,
		() => (planDialogOpen = false)
	);
	let draftToPlan = $state<PlannableDraft | null>(null);
	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const canPlanDrafts = $derived(
		Boolean(workspaceCtx.currentWorkspace?.can_edit) &&
			workspaceCtx.settingsWorkspaceID === workspaceId
	);
	const planTimeZone = $derived(
		workspaceCtx.settingsWorkspaceID === workspaceId
			? workspaceCtx.settings.timezone || 'UTC'
			: 'UTC'
	);

	function plannableDraft(draft: PlannerDraft): PlannableDraft {
		return {
			id: draft.id,
			workspaceId,
			revision: draft.revision,
			title: draft.title,
			scheduledAt: draft.scheduledAt
		};
	}

	function startDraftDrag(event: DragEvent, draft: PlannerDraft) {
		if (!canPlanDrafts || !event.dataTransfer) return;
		draftDrag.current = plannableDraft(draft);
		event.dataTransfer.setData(DRAFT_DRAG_TYPE, draft.id);
		event.dataTransfer.effectAllowed = 'move';
	}

	function endDraftDrag() {
		draftDrag.current = null;
	}

	function draftMenuEntries(draft: PlannerDraft): ObjectMenuEntry[] {
		return [
			{
				kind: 'item',
				id: 'resume',
				label: m.sidebar_resume_draft_action(),
				icon: 'file',
				run: () => onNavigate(draft.href)
			},
			...(canPlanDrafts
				? [
						{
							kind: 'item' as const,
							id: 'plan',
							label: m.calendar_plan_draft_action(),
							icon: 'calendar' as const,
							run: () => {
								draftToPlan = plannableDraft(draft);
								planDialogOpen = true;
							}
						}
					]
				: []),
			{ kind: 'separator', id: 'delete-separator' },
			{
				kind: 'item',
				id: 'delete',
				label: m.common_delete(),
				icon: 'delete',
				destructive: true,
				disabled: deletingDraftId === draft.id,
				reason: m.sidebar_delete_draft_in_progress(),
				run: (event) => requestDraftDelete(event, draft)
			}
		];
	}

	function openDraftMenuFromKeyboard(event: KeyboardEvent, draft: PlannerDraft) {
		if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
		event.preventDefault();
		draftMenuOpenId = draft.id;
	}

	function sidebarDraftsQueryOptions(currentWorkspaceId: string) {
		return schedulingPublicationsQueryOptions(schedulingQueryAPI, currentWorkspaceId, {
			status: 'draft',
			limit: 50,
			allPages: true
		});
	}

	$effect(() => {
		const currentWorkspaceId = workspaceId;
		draftDrag.current = null;
		planDialogOpen = false;
		untrack(() => void loadDrafts(currentWorkspaceId));
		if (!currentWorkspaceId) return;
		const queryKey = sidebarDraftsQueryOptions(currentWorkspaceId).queryKey;
		const keyHash = hashKey(queryKey);
		return queryClient.getQueryCache().subscribe((event) => {
			if (
				event.type !== 'updated' ||
				event.query.queryHash !== keyHash ||
				workspaceId !== currentWorkspaceId
			) {
				return;
			}
			const updated = queryClient.getQueryData<Publication[]>(queryKey);
			if (updated) {
				drafts = plannerDrafts(updated);
				draftsError = '';
			}
		});
	});

	$effect(() => {
		const batch = ui.publicationInvalidations;
		if (batch.revision === 0 || batch.revision === handledInvalidationRevision) return;
		handledInvalidationRevision = batch.revision;
		untrack(() => {
			const currentWorkspaceId = workspaceId;
			if (!currentWorkspaceId) return;
			const invalidation = publicationInvalidationForWorkspace(batch, currentWorkspaceId);
			if (!invalidation) return;
			if (!invalidation.scopes.includes('drafts')) return;
			if (invalidation.draftsReconciled && !draftsError) {
				const state = queryClient.getQueryState<Publication[]>(
					sidebarDraftsQueryOptions(currentWorkspaceId).queryKey
				);
				if (Array.isArray(state?.data) && !state.isInvalidated) {
					drafts = plannerDrafts(state.data);
					return;
				}
			}
			void loadDrafts(currentWorkspaceId, true);
		});
	});

	async function loadDrafts(currentWorkspaceId: string, force = false) {
		if (currentWorkspaceId !== workspaceId) return;
		const request = ++draftsRequest;
		if (!currentWorkspaceId) {
			drafts = [];
			draftsWorkspaceId = '';
			draftsError = '';
			return;
		}
		const workspaceChanged = draftsWorkspaceId !== currentWorkspaceId;
		if (workspaceChanged) {
			draftMutationSequence += 1;
			deleteDraftDialogOpen = false;
			draftPendingDelete = null;
			deletingDraftId = '';
			drafts = [];
			draftsWorkspaceId = currentWorkspaceId;
		}
		draftsError = '';

		try {
			const options = sidebarDraftsQueryOptions(currentWorkspaceId);
			const cached = queryClient.getQueryData<Publication[]>(options.queryKey);
			if (cached !== undefined && request === draftsRequest) {
				drafts = plannerDrafts(cached);
			}
			if (force) {
				await queryClient.invalidateQueries({
					queryKey: options.queryKey,
					exact: true,
					refetchType: 'none'
				});
			}
			const publications = await queryClient.query(options);
			if (request !== draftsRequest) return;
			drafts = plannerDrafts(publications);
		} catch (cause) {
			if (request !== draftsRequest) return;
			draftsError = toUserMessage(cause, m.sidebar_drafts_load_failed());
		}
	}

	function plannerDrafts(publications: Publication[]) {
		return publications
			.map(publicationDraft)
			.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
	}

	function publicationDraft(publication: Publication): PlannerDraft {
		const segments = publication.segments ?? [];
		return {
			id: publication.id,
			revision: publication.revision,
			href: `/publications/${encodeURIComponent(publication.id)}`,
			title: publication.source_text.trim() || publication.title.trim() || m.common_untitled_post(),
			isThread: publication.intent === 'thread',
			postCount: Math.max(1, segments.length),
			hasMedia:
				(publication.media?.length ?? 0) > 0 ||
				segments.some((segment) => (segment.media?.length ?? 0) > 0),
			createdAt: publication.created_at,
			scheduledAt: publication.scheduled_at ?? ''
		};
	}

	function requestDraftDelete(event: MouseEvent, draft: PlannerDraft) {
		draftPendingDelete = draft;
		void requestDestructiveAction(event, () => (deleteDraftDialogOpen = true), deleteDraft);
	}

	async function deleteDraft(): Promise<DestructiveActionOutcome> {
		const draft = draftPendingDelete;
		if (!draft || deletingDraftId) return { ok: false };
		const view: DraftDeleteView = {
			session: captureQueryMutationSession(),
			sequence: ++draftMutationSequence,
			workspaceId,
			draft
		};
		deletingDraftId = draft.id;
		try {
			const { error, response } = await client.DELETE('/publications/{id}', {
				params: {
					path: { id: view.draft.id },
					query: { confirm: true, expected_revision: latestRevision(view.draft) }
				}
			});
			settleQueryMutationSession(view.session, response);
			if (error) {
				if (!draftDeleteViewIsCurrent(view)) return { ok: false };
				// Changed elsewhere. Trying again deletes the version the refreshed list shows.
				if (response.status === 409) {
					void loadDrafts(view.workspaceId, true);
					throw new UserFacingError(m.sidebar_delete_draft_failed());
				}
				throw new Error(m.sidebar_delete_draft_failed(), { cause: error });
			}

			const listKey = schedulingQueryKeys.publicationLists(view.workspaceId);
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				cancel: [{ queryKey: listKey }],
				reconcile: () => {
					queryClient.setQueriesData<Publication[]>({ queryKey: listKey }, (current) =>
						current?.filter((publication) => publication.id !== view.draft.id)
					);
					queryClient.removeQueries({
						queryKey: openPostQueryKeys.publications.detail(view.workspaceId, view.draft.id),
						exact: true
					});
				},
				invalidate: [
					{
						queryKey: openPostQueryKeys.publications.list(view.workspaceId),
						refetchType: 'none'
					}
				]
			});
			if (!reconciled || !draftDeleteViewIsCurrent(view)) return { ok: false };
			drafts = drafts.filter((candidate) => candidate.id !== view.draft.id);
			ui.triggerRefresh({
				workspaceId: view.workspaceId,
				scopes: ['activity', 'calendar', 'drafts'],
				activities: ['draft']
			});
			if (openPath === view.draft.href) onNavigate('/');
			draftPendingDelete = null;
			return {
				ok: true,
				successMessage: m.sidebar_delete_draft_success(),
				returnFocus: draftDeleteReturnFocus
			};
		} catch (error) {
			if (!draftDeleteViewIsCurrent(view)) return { ok: false };
			return {
				ok: false,
				message: toUserMessage(error, m.sidebar_delete_draft_failed())
			};
		} finally {
			if (view.sequence === draftMutationSequence) deletingDraftId = '';
		}
	}

	// The list refreshes a moment after each autosave; the composer knows its own draft sooner.
	function latestRevision(draft: PlannerDraft): number {
		const open = ui.activeComposerDraft;
		if (open?.id === draft.id) return open.revision;
		return drafts.find((candidate) => candidate.id === draft.id)?.revision ?? draft.revision;
	}

	function draftDeleteViewIsCurrent(view: DraftDeleteView): boolean {
		return (
			view.sequence === draftMutationSequence &&
			view.workspaceId === workspaceId &&
			queryMutationSessionIsCurrent(view.session)
		);
	}
</script>

{#if drafts.length > 0 || draftsError}
	<!-- Fits the header and one whole draft row before the sidebar scrolls. -->
	<div class="flex min-h-24 flex-1 flex-col overflow-hidden" data-testid="desktop-sidebar-planner">
		<section class="flex min-h-0 flex-1 flex-col">
			<div class="mb-1 flex h-7 shrink-0 items-center justify-between px-2">
				<div class="flex items-center gap-1.5">
					<span
						bind:this={draftDeleteReturnFocus}
						tabindex="-1"
						class="text-xs font-medium text-sidebar-foreground/70 outline-none"
						>{m.common_drafts()}</span
					>
				</div>
				<button
					type="button"
					class="rounded-sm px-1.5 py-1 text-xs font-medium text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none"
					onclick={() =>
						onNavigate(
							publicationView.current === 'grid'
								? '/publications?tab=drafts&view=grid'
								: '/publications?tab=drafts'
						)}
				>
					{m.sidebar_view_all()}
				</button>
			</div>

			<!-- While the session is expired, the sign-in dialog owns the failure and drafts reload after it. -->
			{#if draftsError && !$auth.sessionExpired}
				<InlineNotice tone="error" message={draftsError} class="mx-1 mb-1">
					{#snippet actions()}
						<button
							type="button"
							class="min-h-9 rounded-md px-2 text-xs font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none"
							onclick={() => void loadDrafts(workspaceId, true)}
						>
							{m.common_retry()}
						</button>
					{/snippet}
				</InlineNotice>
			{/if}

			{#if drafts.length > 0}
				<div class="draft-frame min-h-0 flex-1">
					<ul
						class="draft-list sidebar-planner-scrollbar snap-y snap-proximity space-y-0.5 overflow-y-auto overscroll-contain pe-1"
						data-testid="sidebar-draft-list"
					>
						{#each drafts as draft (draft.id)}
							{@const activeDraft = openPath === draft.href}
							<li class="group/draft-row relative snap-start">
								<ContextMenu.Root>
									<ContextMenu.Trigger>
										{#snippet child({ props })}
											<a
												{...props}
												href={resolve(draft.href as '/')}
												class={[
													'group/draft flex h-11 w-full items-center gap-2 rounded-md px-2 py-1 text-start hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none [@media(pointer:coarse)]:pe-12',
													activeDraft && 'bg-sidebar-accent/60'
												]}
												onpointerenter={() => prefetchDraftComposerData(draft.id, workspaceId)}
												onpointerdown={() => prefetchDraftComposerData(draft.id, workspaceId)}
												onfocus={() => prefetchDraftComposerData(draft.id, workspaceId)}
												onkeydown={(event) => openDraftMenuFromKeyboard(event, draft)}
												draggable={canPlanDrafts ? 'true' : undefined}
												ondragstart={(event) => startDraftDrag(event, draft)}
												ondragend={endDraftDrag}
												aria-label={m.sidebar_resume_draft({ title: draft.title })}
												aria-current={activeDraft ? 'page' : undefined}
											>
												<span class="min-w-0 flex-1">
													<TruncatedText
														text={draft.title}
														side="right"
														class="text-xs leading-5 font-medium text-sidebar-foreground/88"
													/>
													<span
														class="flex items-center gap-1 text-xs leading-4 text-sidebar-foreground/70"
													>
														{#if draft.scheduledAt}
															<ThemeIcon role="calendar" class="size-3 shrink-0" />
															<time datetime={draft.scheduledAt}
																>{formatDateTime(draft.scheduledAt, planTimeZone)}</time
															>
														{:else}<span>{formatRelativeTime(draft.createdAt)}</span>{/if}
														{#if draft.isThread}
															<span aria-hidden="true">·</span>
															<span>{m.sidebar_thread_count({ count: draft.postCount })}</span>
														{/if}
													</span>
												</span>
												{#if draft.hasMedia}
													<ThemeIcon
														role="image"
														class="size-3 shrink-0 text-sidebar-foreground/38"
														aria-label={m.sidebar_has_media()}
													/>
												{/if}
											</a>
										{/snippet}
									</ContextMenu.Trigger>
									<ContextMenu.Content class="min-w-48">
										<ObjectMenuEntries kind="context" entries={draftMenuEntries(draft)} />
									</ContextMenu.Content>
								</ContextMenu.Root>
								<ObjectActionsMenu
									label={m.sidebar_draft_actions({ title: draft.title })}
									entries={draftMenuEntries(draft)}
									bind:open={
										() => draftMenuOpenId === draft.id,
										(next) => (draftMenuOpenId = next ? draft.id : '')
									}
									contentClass="min-w-48"
									class="absolute end-1 top-1/2 size-8 -translate-y-1/2 bg-sidebar-accent text-sidebar-foreground/70 opacity-0 group-focus-within/draft-row:opacity-100 group-hover/draft-row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:size-11 [@media(pointer:coarse)]:opacity-100"
								/>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
		</section>
	</div>
{/if}

{#if planDialogPart.component}
	<planDialogPart.component
		bind:open={planDialogOpen}
		draft={draftToPlan}
		timeZone={planTimeZone}
	/>
{/if}

{#if deleteDraftDialogPart.component}
	<deleteDraftDialogPart.component
		bind:open={deleteDraftDialogOpen}
		title={m.common_delete_this_draft()}
		description={m.compose_delete_draft_body()}
		onConfirm={deleteDraft}
	/>
{/if}

<style>
	/* Only whole rows: a row is 2.75rem with a 0.125rem gap, and the last one has no gap. */
	.draft-frame {
		container-type: size;
	}

	.draft-list {
		max-height: calc(round(down, 100cqh + 0.125rem, 2.875rem) - 0.125rem);
	}

	.sidebar-planner-scrollbar {
		scrollbar-width: thin;
		scrollbar-color: color-mix(in oklch, var(--sidebar-foreground) 22%, transparent) transparent;
	}

	.sidebar-planner-scrollbar::-webkit-scrollbar {
		width: 6px;
	}

	.sidebar-planner-scrollbar::-webkit-scrollbar-track {
		background: transparent;
	}

	.sidebar-planner-scrollbar::-webkit-scrollbar-button {
		display: none;
		width: 0;
		height: 0;
	}

	.sidebar-planner-scrollbar::-webkit-scrollbar-thumb {
		border-radius: 999px;
		background-color: color-mix(in oklch, var(--sidebar-foreground) 22%, transparent);
	}

	@media (hover: hover) and (pointer: fine) {
		.sidebar-planner-scrollbar::-webkit-scrollbar-thumb:hover {
			background-color: color-mix(in oklch, var(--sidebar-foreground) 34%, transparent);
		}
	}
</style>
