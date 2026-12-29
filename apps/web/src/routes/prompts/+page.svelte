<script lang="ts">
	import { onDestroy } from 'svelte';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { client } from '#lib/api/client.ts';
	import { Switch } from '@openpost/ui/components/switch';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import { Label } from '@openpost/ui/components/label';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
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
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import * as Select from '@openpost/ui/components/select';
	import * as Dialog from '@openpost/ui/components/dialog';
	import PageContainer from '#lib/components/page-container.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ListSearch from '#lib/components/list-search.svelte';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { m } from '#lib/paraglide/messages.js';

	let selectedCategory = $state('all');
	let showExamples = $state(false);
	let randomID = $state('');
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
	let saveError = $state('');
	const changes = getOptionalUnsavedChanges();
	const changesKey = `prompt-${crypto.randomUUID()}`;
	const dirty = $derived(
		newPromptText !== (editingPrompt?.text ?? '') ||
			newPromptExample !== (editingPrompt?.example ?? '') ||
			(editingPrompt && newPromptCategory !== editingPrompt.category)
	);
	const textLength = $derived(Array.from(newPromptText.trim()).length);
	const exampleLength = $derived(Array.from(newPromptExample.trim()).length);
	const validPrompt = $derived(
		textLength > 0 && textLength <= 500 && exampleLength <= 2000 && Boolean(newPromptCategory)
	);
	let search = $state('');
	let deleteDialogOpen = $state(false);
	let promptToDelete = $state.raw<Prompt | null>(null);
	let mutationSequence = 0;
	let mutationWorkspaceID = '';
	let mutationActorID = '';
	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const canWrite = $derived(Boolean(workspaceCtx.currentWorkspace?.can_edit));

	$effect(() => {
		changes?.set(
			changesKey,
			showAddPrompt && Boolean(dirty || submitting),
			submitting ? m.settings_ai_prompts_saving() : m.compose_writing_prompt(),
			{ discardable: !submitting }
		);
	});
	onDestroy(() => {
		mutationSequence += 1;
		changes?.clear(changesKey);
	});

	interface PromptMutationView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceID: string;
	}
	const promptsQuery = createQuery(() => promptsQueryOptions(promptQueryAPI, workspaceID));
	const categoriesQuery = createQuery(() => promptCategoriesQueryOptions(promptQueryAPI));
	const query = $derived(search.trim().toLocaleLowerCase());
	const prompts = $derived(
		(promptsQuery.data ?? []).filter((prompt) => {
			if (selectedCategory === 'mine' && prompt.is_built_in) return false;
			if (
				selectedCategory !== 'mine' &&
				selectedCategory !== 'all' &&
				selectedCategory !== prompt.category
			)
				return false;
			return !query || matchesPrompt(prompt) || prompt.example?.toLocaleLowerCase().includes(query);
		})
	);
	const groups = $derived(Map.groupBy(prompts, (prompt) => prompt.category));
	const randomPrompt = $derived(prompts.find((prompt) => prompt.id === randomID));

	const hasPromptData = $derived(promptsQuery.data !== undefined);
	const categories = $derived(
		categoriesQuery.data?.length
			? categoriesQuery.data
			: [
					...new Set(
						(promptsQuery.data ?? [])
							.filter((item) => item.is_built_in)
							.map((item) => item.category)
					)
				]
	);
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
		randomID = '';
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
		if (prompt ? !canEditPrompt(prompt) : !canWrite) return;
		saveError = '';
		mutationSequence += 1;
		editingPrompt = prompt;
		newPromptText = prompt?.text ?? '';
		newPromptExample = prompt?.example ?? '';
		newPromptCategory =
			prompt?.category ??
			(categories.includes(selectedCategory) ? selectedCategory : categories[0]) ??
			'';
		editorOrigin = {
			target: event?.currentTarget ?? null,
			workspaceID,
			session: captureQueryMutationSession()
		};
		submitting = false;
		showAddPrompt = true;
	}

	async function closePromptEditor() {
		if (submitting) return;
		const sequence = mutationSequence;
		if (dirty && changes && !(await changes.confirmDiscard('navigation', changesKey))) return;
		if (sequence !== mutationSequence) return;
		mutationSequence += 1;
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
		if (submitting || !showAddPrompt || !workspaceID || !validPrompt) return;
		if (editingPrompt ? !canEditPrompt(editingPrompt) : !canWrite) return;
		saveError = '';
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
			if (err) throw apiProblem({ error: err, response });
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				invalidate: [{ queryKey: promptQueryKeys.lists(view.workspaceID) }]
			});
			if (!reconciled || !promptMutationViewIsCurrent(view)) return;
			showAddPrompt = false;
			newPromptText = '';
			newPromptExample = '';
			showToast(target ? m.prompts_saved() : m.prompts_created(), 'success');
		} catch (e) {
			if (!promptMutationViewIsCurrent(view)) return;
			saveError = toUserMessage(e, target ? m.prompts_save_failed() : m.prompts_create_failed());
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
		if (!prompt || !canEditPrompt(prompt)) return { ok: false };
		const view = capturePromptMutationView();
		try {
			const { error: err, response } = await client.DELETE('/prompts/{id}', {
				params: { path: { id: prompt.id } }
			});
			settleQueryMutationSession(view.session, response);
			if (err) throw apiProblem({ error: err, response });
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

	function matchesPrompt(prompt: Prompt) {
		return (
			prompt.text.toLocaleLowerCase().includes(query) ||
			prompt.category.toLocaleLowerCase().includes(query)
		);
	}

	function getRandomPrompt() {
		const choices =
			prompts.length > 1 ? prompts.filter((prompt) => prompt.id !== randomID) : prompts;
		randomID = choices[Math.floor(Math.random() * choices.length)]?.id ?? '';
	}

	function setSearch(value: string) {
		search = value;
		randomID = '';
	}

	function usePrompt(prompt: Prompt) {
		if (!canWrite || !ui.startNewPost()) return;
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
	loading={routeLoading}
	loadingMessage={m.common_loading()}
	headerActionLayout="inline"
>
	{#snippet actions()}
		{#if canWrite}
			<Button variant="outline" onclick={(event) => openPromptEditor(null, event)} class="gap-2">
				<ThemeIcon role="add" class="size-4" />
				{m.prompts_add()}
			</Button>
		{/if}
	{/snippet}

	{#snippet navigation()}
		<div class="flex flex-col gap-2 lg:flex-row lg:items-center lg:gap-4">
			<div class="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
				<ListSearch
					bind:value={() => search, setSearch}
					label={m.prompts_search()}
					onclear={() => setSearch('')}
					class="min-w-0 flex-1"
				/>
				<Select.Root
					type="single"
					value={selectedCategory}
					onValueChange={(value) => {
						selectedCategory = value;
						randomID = '';
					}}
				>
					<Select.Trigger
						bind:ref={categoryFilter}
						class="w-full shrink-0 sm:w-52"
						aria-label={m.common_category()}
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
			<div class="flex flex-wrap items-center justify-between gap-3">
				<Label
					class="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 text-sm font-medium wrap-anywhere"
					for="show-examples"
				>
					<Switch id="show-examples" bind:checked={showExamples} />
					{m.prompts_show_examples()}
				</Label>
				<Button
					onclick={getRandomPrompt}
					variant="outline"
					class="gap-2"
					disabled={!prompts.length}
				>
					<ProtectedIcon icon="editor-shuffle" class="size-4" />
					{m.prompts_random()}
				</Button>
			</div>
		</div>
	{/snippet}

	<div class="space-y-6">
		{#if randomPrompt}
			<section
				class="rounded-md border bg-card p-4"
				aria-label={m.compose_writing_prompt()}
				aria-live="polite"
			>
				<div class="flex items-start justify-between gap-3">
					<p class="text-base leading-6 font-medium wrap-anywhere whitespace-pre-wrap" dir="auto">
						{randomPrompt.text}
					</p>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={m.common_dismiss()}
						onclick={() => (randomID = '')}
					>
						<ThemeIcon role="close" class="size-4" />
					</Button>
				</div>
				{#if randomPrompt.example}
					<div class="mt-3 border-t pt-3">
						<p class="text-xs font-medium text-muted-foreground">{m.prompts_example_label()}</p>
						<p class="mt-2 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap" dir="auto">
							{randomPrompt.example}
						</p>
					</div>
				{/if}
				{#if canWrite}
					<Button
						variant="outline"
						class="mt-3 gap-2"
						onclick={() => randomPrompt && usePrompt(randomPrompt)}
					>
						<ThemeIcon role="add" class="size-4" />{m.common_new_post()}
					</Button>
				{/if}
			</section>
		{/if}
		{#if categoriesError}
			<AppToast
				message={categoriesError}
				tone="error"
				actionLabel={m.common_retry()}
				onAction={() => void categoriesQuery.refetch()}
			/>
		{/if}
		{#if error && hasPromptData}
			<AppToast
				message={error}
				tone="error"
				actionLabel={m.common_retry()}
				onAction={() => void promptsQuery.refetch()}
			/>
		{:else if error}
			<InlineNotice tone="error" message={error}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => void promptsQuery.refetch()}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}

		{#if loading && hasPromptData}
			<span class="sr-only" role="status">{m.common_loading()}</span>
		{/if}
		{#if hasPromptData && prompts.length === 0 && search.trim()}
			<EmptyState
				themeIconRole="search"
				title={m.prompts_no_match()}
				actionLabel={m.posts_clear_search()}
				onAction={() => setSearch('')}
				size="lg"
			/>
		{:else if hasPromptData && prompts.length === 0}
			<EmptyState
				themeIconRole="idea"
				title={m.prompts_empty()}
				size="lg"
				actionLabel={selectedCategory !== 'all' ? m.prompts_all_categories() : undefined}
				onAction={() => (selectedCategory = 'all')}
			/>
		{:else if hasPromptData}
			{#each groups as [category, categoryPrompts] (category)}
				<section>
					<SectionHeading class="mb-2 wrap-anywhere">{categoryLabel(category)}</SectionHeading>
					<ItemList>
						{#each categoryPrompts as prompt (prompt.id)}
							{#snippet title()}
								<span class="min-w-0 flex-1 font-normal wrap-anywhere">
									<span dir="auto" class="block whitespace-pre-wrap">{prompt.text}</span>
									{#if prompt.example && (showExamples || (query && !matchesPrompt(prompt)))}
										<span
											class="mt-2 block border-s-2 ps-3 whitespace-pre-wrap text-muted-foreground"
											dir="auto"
										>
											{prompt.example}
										</span>
									{/if}
								</span>
							{/snippet}
							{#snippet actions()}
								<Button
									variant="ghost"
									size="icon-sm"
									onclick={(event) => openPromptEditor(prompt, event)}
									aria-label={m.prompts_edit_title()}
								>
									<ThemeIcon role="edit" class="size-4" />
								</Button>
								<Button
									variant="ghost"
									size="icon-sm"
									onclick={() => requestDeletePrompt(prompt)}
									aria-label={m.prompts_delete()}
								>
									<ThemeIcon role="delete" class="size-4" />
								</Button>
							{/snippet}
							<ItemRow
								{title}
								actions={canEditPrompt(prompt) ? actions : undefined}
								onclick={canWrite ? () => usePrompt(prompt) : undefined}
								targetLabel={m.prompts_write_from({ prompt: prompt.text })}
							/>
						{/each}
					</ItemList>
				</section>
			{/each}
		{/if}

		<Dialog.Root
			bind:open={
				() => showAddPrompt,
				(open) => {
					if (!open) void closePromptEditor();
				}
			}
		>
			<Dialog.Content
				bind:ref={editorContent}
				aria-describedby={undefined}
				onCloseAutoFocus={restorePromptEditorFocus}
				showCloseButton={!submitting}
				class="sm:max-w-lg"
			>
				<form
					class="min-w-0"
					aria-busy={submitting}
					onsubmit={(event) => {
						event.preventDefault();
						void savePrompt();
					}}
				>
					<Dialog.Header>
						<Dialog.Title>{editingPrompt ? m.prompts_edit_title() : m.prompts_add()}</Dialog.Title>
					</Dialog.Header>
					<div class="space-y-4 py-4">
						<label class="sr-only" for="prompt-text">{m.prompts_text()}</label>
						<Textarea
							id="prompt-text"
							required
							disabled={submitting}
							aria-invalid={textLength > 500}
							aria-describedby={textLength > 500 ? 'prompt-limit' : undefined}
							unstyled
							dir="auto"
							bind:value={newPromptText}
							placeholder={m.prompts_text_placeholder()}
							rows={2}
							class="field-sizing-content max-h-32 min-h-14 w-full resize-none rounded-sm border-0 bg-transparent p-0 text-xl leading-7 font-semibold text-pretty shadow-none outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
						/>
						{#if textLength > 500}
							<p id="prompt-limit" role="alert" class="text-sm text-destructive">
								{textLength} / 500
							</p>
						{/if}
						<div
							class="border-s-2 ps-3 transition-colors focus-within:border-ring motion-reduce:transition-none"
						>
							<label class="text-xs font-medium text-muted-foreground" for="prompt-example">
								{m.prompts_example()}
							</label>
							<Textarea
								id="prompt-example"
								disabled={submitting}
								aria-invalid={exampleLength > 2000}
								unstyled
								dir="auto"
								aria-describedby={exampleLength > 2000 ? 'example-limit' : 'prompt-example-hint'}
								bind:value={newPromptExample}
								placeholder={m.prompts_example_placeholder()}
								rows={2}
								class="mt-1 field-sizing-content max-h-32 min-h-12 w-full resize-none rounded-sm border-0 bg-transparent p-0 text-base leading-6 shadow-none outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring md:text-sm md:leading-6"
							/>
						</div>
						{#if exampleLength > 2000}
							<p id="example-limit" role="alert" class="text-sm text-destructive">
								{exampleLength} / 2000
							</p>
						{:else}
							<p id="prompt-example-hint" class="text-xs text-muted-foreground">
								{m.prompts_example_preview_hint()}
							</p>
						{/if}
						{#if saveError}<InlineNotice tone="error" message={saveError} />{/if}
						{#if !categories.length && !newPromptCategory}
							<InlineNotice tone="error" message={categoriesError || m.prompts_load_failed()}>
								{#snippet actions()}
									<Button
										variant="outline"
										size="sm"
										disabled={categoriesQuery.isFetching}
										onclick={() => void categoriesQuery.refetch()}
									>
										{m.common_retry()}
									</Button>
								{/snippet}
							</InlineNotice>
						{/if}
					</div>
					<Dialog.Footer>
						<Select.Root
							type="single"
							value={newPromptCategory}
							disabled={submitting || !categories.length}
							onValueChange={(v) => (newPromptCategory = v)}
						>
							<Select.Trigger
								id="prompt-category"
								class="w-full sm:me-auto sm:w-auto sm:max-w-52"
								aria-label={m.common_category()}
							>
								<span class="truncate">
									{newPromptCategory
										? categoryLabel(newPromptCategory)
										: m.prompts_select_category()}
								</span>
							</Select.Trigger>
							<Select.Content>
								{#each categories as category (category)}
									<Select.Item value={category}>{categoryLabel(category)}</Select.Item>
								{/each}
							</Select.Content>
						</Select.Root>
						<Button onclick={closePromptEditor} disabled={submitting} variant="outline">
							{m.common_cancel()}
						</Button>
						<Button type="submit" disabled={!validPrompt || submitting}>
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
