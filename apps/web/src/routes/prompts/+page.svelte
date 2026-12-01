<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { client } from '#lib/api/client.ts';
	import type { operations } from '#lib/api/types.js';
	import { ThemeIcon, ProtectedIcon } from '#lib/themes/icons/index.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		promptCategoriesQueryOptions,
		promptQueryKeys,
		promptsQueryOptions,
		type Prompt
	} from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { promptQueryAPI } from '#lib/query/prompts.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';
	import * as Select from '#lib/components/ui/select/index.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import PageContainer from '#lib/components/page-container.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ListSearch from '#lib/components/list-search.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { m } from '#lib/paraglide/messages.js';
	type PromptsQueryParams = NonNullable<operations['get-random-prompt']['parameters']['query']>;

	let selectedCategory = $state<string>('all');
	let randomPrompt = $state.raw<Prompt | null>(null);
	let randomLoading = $state(false);
	let randomSequence = 0;
	let showAddPrompt = $state(false);
	let editingPrompt = $state.raw<Prompt | null>(null);
	let editorContent = $state<HTMLDivElement | null>(null);
	let categoryFilter = $state<HTMLButtonElement | null>(null);
	let editorOrigin: {
		target: EventTarget | null;
		workspaceID: string;
		session: QueryMutationSession;
	} | null = null;
	let newPromptText = $state('');
	let newPromptExample = $state('');
	let newPromptCategory = $state('');
	let submitting = $state(false);
	let search = $state('');
	let deleteDialogOpen = $state(false);
	let promptToDelete = $state.raw<Prompt | null>(null);
	let mutationSequence = 0;
	let mutationWorkspaceID = '';
	let mutationActorID = '';
	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');

	interface PromptMutationView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceID: string;
	}
	/** 'all', 'mine' (prompts you or your Workspace added), or one category. */
	const categoryParam = $derived(
		selectedCategory === 'all' || selectedCategory === 'mine' ? '' : selectedCategory
	);
	const promptsQuery = createQuery(() => ({
		...promptsQueryOptions(promptQueryAPI, workspaceID, categoryParam),
		placeholderData: (previousData, previousQuery) =>
			previousQuery?.queryKey[3] === workspaceID ? previousData : undefined
	}));
	const categoriesQuery = createQuery(() => promptCategoriesQueryOptions(promptQueryAPI));
	const prompts = $derived.by<Prompt[]>(() => {
		const query = search.trim().toLocaleLowerCase();
		return (promptsQuery.data ?? []).filter(
			(prompt) =>
				(selectedCategory !== 'mine' || !prompt.is_built_in) &&
				(!query ||
					prompt.text.toLocaleLowerCase().includes(query) ||
					(prompt.example ?? '').toLocaleLowerCase().includes(query) ||
					prompt.category.toLocaleLowerCase().includes(query))
		);
	});
	const hasPromptData = $derived(promptsQuery.data !== undefined);
	const categories = $derived(categoriesQuery.data ?? []);
	const loading = $derived(promptsQuery.isFetching);
	const hasCategoryData = $derived(categoriesQuery.data !== undefined);
	const routeLoading = $derived(
		!workspaceCtx.currentWorkspace ||
			promptsQuery.isPending ||
			(categoriesQuery.isPending && !hasCategoryData)
	);
	const error = $derived(
		promptsQuery.error ? toUserMessage(promptsQuery.error, m.prompts_load_failed()) : ''
	);
	const categoriesError = $derived(
		categoriesQuery.error ? toUserMessage(categoriesQuery.error, m.prompts_load_failed()) : ''
	);

	/** Built-in categories are Title Case on the server; show them in sentence case. */
	function categoryLabel(category: string): string {
		return category
			.split(' ')
			.map((word, index) =>
				index > 0 && /^[A-Z][a-z]/u.test(word) ? word.toLocaleLowerCase() : word
			)
			.join(' ')
			.replace(/-To\b/u, '-to');
	}

	$effect(() => {
		const actorID = $auth.user?.id ?? '';
		if (mutationWorkspaceID === workspaceID && mutationActorID === actorID) return;
		mutationWorkspaceID = workspaceID;
		mutationActorID = actorID;
		mutationSequence += 1;
		randomSequence += 1;
		randomPrompt = null;
		randomLoading = false;
		showAddPrompt = false;
		editingPrompt = null;
		editorOrigin = null;
		newPromptText = '';
		newPromptExample = '';
		newPromptCategory = '';
		submitting = false;
		deleteDialogOpen = false;
		promptToDelete = null;
	});

	function capturePromptMutationView(): PromptMutationView {
		return {
			session: captureQueryMutationSession(),
			sequence: ++mutationSequence,
			workspaceID
		};
	}

	function promptMutationViewIsCurrent(view: PromptMutationView): boolean {
		return (
			view.sequence === mutationSequence &&
			view.workspaceID === workspaceID &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	function canEditPrompt(prompt: Prompt): boolean {
		if (prompt.is_built_in) return false;
		const isCreator = prompt.user_id === $auth.user?.id;
		if (!prompt.workspace_id) return isCreator;
		const workspace = workspaceCtx.currentWorkspace;
		return Boolean(
			workspace?.id === prompt.workspace_id &&
			workspace.can_edit &&
			(isCreator || workspace.role === 'admin')
		);
	}

	function openPromptEditor(prompt: Prompt | null, event?: MouseEvent) {
		if (prompt && !canEditPrompt(prompt)) return;
		mutationSequence += 1;
		editingPrompt = prompt;
		newPromptText = prompt?.text ?? '';
		newPromptExample = prompt?.example ?? '';
		newPromptCategory = prompt?.category ?? categories[0] ?? '';
		editorOrigin = {
			target: event?.currentTarget ?? null,
			workspaceID,
			session: captureQueryMutationSession()
		};
		submitting = false;
		showAddPrompt = true;
	}

	function closePromptEditor() {
		mutationSequence += 1;
		submitting = false;
		showAddPrompt = false;
	}

	function restorePromptEditorFocus(event: Event) {
		event.preventDefault();
		if (
			!editorOrigin ||
			editorOrigin.workspaceID !== workspaceID ||
			!queryMutationSessionIsCurrent(editorOrigin.session)
		)
			return;
		const active = document.activeElement;
		if (active && active !== document.body && !editorContent?.contains(active)) return;
		const target = editorOrigin.target;
		if (target instanceof HTMLElement && target.isConnected) target.focus();
		else categoryFilter?.focus();
	}

	async function savePrompt() {
		if (!workspaceCtx.currentWorkspace || !newPromptText.trim() || !newPromptCategory) return;
		const view = capturePromptMutationView();
		const target = editingPrompt;
		const text = newPromptText.trim();
		const example = newPromptExample.trim();
		const category = newPromptCategory;
		submitting = true;
		try {
			const result = target
				? await client.PUT('/prompts/{id}', {
						params: { path: { id: target.id } },
						body: { text, example, category }
					})
				: await client.POST('/prompts', {
						body: { workspace_id: view.workspaceID, text, example, category }
					});
			const { error: err, response } = result;
			settleQueryMutationSession(view.session, response);
			if (err) throw { detail: err.detail, status: response.status };
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				invalidate: [{ queryKey: promptQueryKeys.lists(view.workspaceID) }]
			});
			if (!reconciled || !promptMutationViewIsCurrent(view)) return;
			if (target && randomPrompt?.id === target.id && result.data) randomPrompt = result.data;
			showAddPrompt = false;
			newPromptText = '';
			newPromptExample = '';
			showToast(target ? m.prompts_saved() : m.prompts_created(), 'success');
		} catch (e) {
			if (!promptMutationViewIsCurrent(view)) return;
			showToast(
				toUserMessage(e, target ? m.prompts_save_failed() : m.prompts_create_failed()),
				'error'
			);
		} finally {
			if (view.sequence === mutationSequence) submitting = false;
		}
	}

	function requestDeletePrompt(prompt: Prompt) {
		promptToDelete = prompt;
		deleteDialogOpen = true;
	}

	async function deletePrompt(): Promise<DestructiveActionOutcome> {
		const prompt = promptToDelete;
		if (!prompt) return { ok: false };
		const view = capturePromptMutationView();
		try {
			const { error: err, response } = await client.DELETE('/prompts/{id}', {
				params: { path: { id: prompt.id } }
			});
			settleQueryMutationSession(view.session, response);
			if (err) throw { detail: err.detail, status: response.status };
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				invalidate: [{ queryKey: promptQueryKeys.lists(view.workspaceID) }]
			});
			if (!reconciled || !promptMutationViewIsCurrent(view)) return { ok: false };
			promptToDelete = null;
			return { ok: true, successMessage: m.prompts_deleted() };
		} catch (e) {
			if (!promptMutationViewIsCurrent(view)) return { ok: false };
			return { ok: false, message: toUserMessage(e, m.prompts_delete_failed()) };
		}
	}

	async function getRandomPrompt() {
		if (!workspaceID || randomLoading) return;
		const session = captureQueryMutationSession();
		const sequence = ++randomSequence;
		const selectedWorkspace = workspaceID;
		const category = selectedCategory;
		const isCurrent = () =>
			sequence === randomSequence &&
			selectedWorkspace === workspaceID &&
			category === selectedCategory &&
			queryMutationSessionIsCurrent(session);
		randomLoading = true;
		try {
			const params: PromptsQueryParams = { workspace_id: selectedWorkspace };
			if (category !== 'all' && category !== 'mine') params.category = category;
			const {
				data,
				error: err,
				response
			} = await client.GET('/prompts/random', {
				params: { query: params }
			});
			if (!isCurrent()) return;
			if (err || !data) throw { detail: err?.detail, status: response.status };
			randomPrompt = data;
		} catch (e) {
			if (!isCurrent()) return;
			showToast(toUserMessage(e, m.prompts_random_failed()), 'error');
		} finally {
			if (sequence === randomSequence) randomLoading = false;
		}
	}

	function usePrompt(prompt: Prompt) {
		if (!ui.startNewPost()) return;
		ui.setPrompt({ text: prompt.text, example: prompt.example ?? '' });
		void goto(resolve('/'));
	}

	$effect(() => {
		if (categories.length > 0 && !newPromptCategory) newPromptCategory = categories[0];
	});
</script>

<svelte:head>
	<title>{appBranding.title(m.prompts_page_title())}</title>
</svelte:head>

<PageContainer
	title={m.sidebar_prompts()}
	themeIconRole="idea"
	loading={routeLoading}
	loadingMessage={m.common_loading()}
	loadingLayout="grid"
>
	{#snippet actions()}
		<Button
			onclick={getRandomPrompt}
			variant="outline"
			class="gap-2"
			disabled={!workspaceID}
			aria-disabled={randomLoading}
			aria-busy={randomLoading}
		>
			<ProtectedIcon icon="editor-shuffle" class="size-4" />
			{m.prompts_random()}
		</Button>
		<Button onclick={(event) => openPromptEditor(null, event)} class="gap-2">
			<ThemeIcon role="add" class="size-4" />
			{m.prompts_add()}
		</Button>
	{/snippet}

	{#snippet navigation()}
		<div class="flex items-center gap-2 pb-4">
			<ListSearch bind:value={search} label={m.prompts_search()} class="min-w-0 flex-1" />
			<Select.Root
				type="single"
				value={selectedCategory}
				onValueChange={(value) => {
					selectedCategory = value;
					randomSequence += 1;
					randomPrompt = null;
					randomLoading = false;
				}}
			>
				<Select.Trigger
					bind:ref={categoryFilter}
					class="w-36 shrink-0 sm:w-48"
					aria-label={m.prompts_category()}
				>
					<span class="truncate">
						{selectedCategory === 'all'
							? m.prompts_all_categories()
							: selectedCategory === 'mine'
								? m.prompts_yours()
								: categoryLabel(selectedCategory)}
					</span>
				</Select.Trigger>
				<Select.Content>
					<Select.Item value="all">{m.prompts_all_categories()}</Select.Item>
					<Select.Item value="mine">{m.prompts_yours()}</Select.Item>
					<Select.Separator />
					{#each categories as category (category)}
						<Select.Item value={category}>{categoryLabel(category)}</Select.Item>
					{/each}
				</Select.Content>
			</Select.Root>
		</div>
	{/snippet}

	<div class="space-y-6">
		{#if randomLoading}
			<p class="text-sm text-muted-foreground" role="status">{m.common_loading()}</p>
		{/if}
		{#if randomPrompt}
			<section
				class="rounded-md border bg-card p-4"
				aria-label={m.compose_writing_prompt()}
				aria-live="polite"
			>
				<SectionHeading level={2} size="section">{m.compose_writing_prompt()}</SectionHeading>
				<p class="mt-2 text-sm leading-relaxed whitespace-pre-wrap" dir="auto">
					{randomPrompt.text}
				</p>
				{#if randomPrompt.example}
					<div class="mt-3 border-t pt-3">
						<h3 class="text-xs font-medium text-muted-foreground">{m.prompts_example_label()}</h3>
						<p class="mt-2 text-sm leading-relaxed whitespace-pre-wrap" dir="auto">
							{randomPrompt.example}
						</p>
					</div>
				{/if}
				<Button class="mt-3 gap-2" onclick={() => randomPrompt && usePrompt(randomPrompt)}>
					<ThemeIcon role="add" class="size-4" />{m.sidebar_new_post()}
				</Button>
			</section>
		{/if}
		{#if categoriesError}
			<InlineNotice tone="error" message={categoriesError}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => void categoriesQuery.refetch()}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if error}
			<InlineNotice tone="error" message={error}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => void promptsQuery.refetch()}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}

		<!-- Prompts Grid -->
		{#if loading && hasPromptData}
			<span class="sr-only" role="status">{m.common_loading()}</span>
		{/if}
		{#if hasPromptData && prompts.length === 0 && search.trim()}
			<EmptyState
				themeIconRole="search"
				title={m.prompts_no_match()}
				actionLabel={m.media_clear_search()}
				onAction={() => (search = '')}
				variant="dashed"
				size="lg"
			/>
		{:else if hasPromptData && prompts.length === 0}
			<EmptyState
				themeIconRole="idea"
				title={m.prompts_empty()}
				actionLabel={m.prompts_add()}
				onAction={() => openPromptEditor(null)}
				variant="dashed"
				size="lg"
			/>
		{:else if hasPromptData}
			{@const groupedPrompts = prompts.reduce(
				(acc, prompt) => {
					if (!acc[prompt.category]) acc[prompt.category] = [];
					acc[prompt.category].push(prompt);
					return acc;
				},
				{} as Record<string, Prompt[]>
			)}

			<div class="space-y-6">
				{#each Object.entries(groupedPrompts) as [category, categoryPrompts] (category)}
					<section>
						<SectionHeading level={2} size="compact" class="mb-3">
							{categoryLabel(category)}
						</SectionHeading>
						<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
							{#each categoryPrompts as prompt (prompt.id)}
								<article
									class="group flex flex-col rounded-md border bg-card transition-colors hover:border-accent"
								>
									<button
										type="button"
										class="flex-1 rounded-md p-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
										onclick={() => usePrompt(prompt)}
										aria-label={m.prompts_write_from({ prompt: prompt.text })}
									>
										<p
											class="line-clamp-3 text-sm leading-relaxed text-foreground/80 group-hover:text-foreground"
											dir="auto"
										>
											{prompt.text}
										</p>
										{#if prompt.example}
											<p
												class="mt-2 line-clamp-3 border-t pt-2 text-xs leading-relaxed text-muted-foreground group-hover:text-muted-foreground/80"
												dir="auto"
											>
												<span class="font-medium">{m.prompts_example_label()}:</span>
												{prompt.example}
											</p>
										{/if}
									</button>
									{#if !prompt.is_built_in}
										<div
											class="flex min-h-10 w-full items-center justify-end gap-1 border-t px-2 py-1"
										>
											{#if canEditPrompt(prompt)}
												<Tip label={m.prompts_edit_title()}>
													{#snippet trigger(tipProps)}
														<Button
															{...tipProps}
															variant="ghost"
															size="icon-sm"
															onclick={(event) => openPromptEditor(prompt, event)}
															aria-label={m.prompts_edit_title()}
														>
															<ThemeIcon role="edit" class="size-3.5" />
														</Button>
													{/snippet}
												</Tip>
											{/if}
											<Tip label={m.prompts_delete()}>
												{#snippet trigger(tipProps)}
													<Button
														{...tipProps}
														variant="ghost"
														size="icon-sm"
														class="text-muted-foreground hover:text-destructive"
														onclick={() => requestDeletePrompt(prompt)}
														aria-label={m.prompts_delete()}
													>
														<ThemeIcon role="delete" class="size-3.5" />
													</Button>
												{/snippet}
											</Tip>
										</div>
									{/if}
								</article>
							{/each}
						</div>
					</section>
				{/each}
			</div>
		{/if}

		<Dialog.Root
			bind:open={showAddPrompt}
			onOpenChange={(open) => {
				if (!open) closePromptEditor();
			}}
		>
			<Dialog.Content
				bind:ref={editorContent}
				onCloseAutoFocus={restorePromptEditorFocus}
				class="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
			>
				<form
					onsubmit={(event) => {
						event.preventDefault();
						void savePrompt();
					}}
				>
					<Dialog.Header>
						<Dialog.Title
							>{editingPrompt ? m.prompts_edit_title() : m.prompts_add_title()}</Dialog.Title
						>
						<Dialog.Description>{m.prompts_description()}</Dialog.Description>
					</Dialog.Header>
					<div class="space-y-4 py-4">
						<div class="space-y-2">
							<label class="text-sm font-medium" for="prompt-text">{m.prompts_text()}</label>
							<Textarea
								id="prompt-text"
								bind:value={newPromptText}
								placeholder={m.prompts_text_placeholder()}
								rows={3}
							/>
						</div>
						<div class="space-y-2">
							<label class="text-sm font-medium" for="prompt-example">{m.prompts_example()}</label>
							<Textarea
								id="prompt-example"
								bind:value={newPromptExample}
								placeholder={m.prompts_example_placeholder()}
								rows={4}
							/>
							<p class="text-xs text-muted-foreground">{m.prompts_example_hint()}</p>
						</div>
						<div class="space-y-2">
							<label class="text-sm font-medium" for="prompt-category">{m.prompts_category()}</label
							>
							<Select.Root
								type="single"
								value={newPromptCategory}
								onValueChange={(v) => (newPromptCategory = v)}
							>
								<Select.Trigger id="prompt-category" class="w-full">
									{newPromptCategory
										? categoryLabel(newPromptCategory)
										: m.prompts_select_category()}
								</Select.Trigger>
								<Select.Content>
									{#each categories as category (category)}
										<Select.Item value={category}>{categoryLabel(category)}</Select.Item>
									{/each}
								</Select.Content>
							</Select.Root>
						</div>
					</div>
					<Dialog.Footer>
						<Button onclick={closePromptEditor} variant="outline">{m.common_cancel()}</Button>
						<Button
							type="submit"
							disabled={!newPromptText.trim() || !newPromptCategory || submitting}
						>
							{#if submitting}
								<ProtectedIcon
									icon="loading"
									class="me-2 h-4 w-4 animate-spin motion-reduce:animate-none"
								/>
							{/if}
							{editingPrompt ? m.common_save() : m.prompts_add()}
						</Button>
					</Dialog.Footer>
				</form>
			</Dialog.Content>
		</Dialog.Root>
	</div>
</PageContainer>

<DestructiveConfirmDialog
	bind:open={deleteDialogOpen}
	title={m.prompts_delete_title()}
	description={m.prompts_delete_body()}
	confirmLabel={m.prompts_delete()}
	onConfirm={deletePrompt}
/>
