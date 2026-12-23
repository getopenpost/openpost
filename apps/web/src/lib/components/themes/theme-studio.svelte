<script lang="ts">
	import { createInfiniteQuery, createQueries, createQuery } from '@tanstack/svelte-query';
	import { mode } from 'mode-watcher';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import {
		themeOrganizationThemeOptions,
		themeOrganizationThemesInfiniteOptions,
		themeSettingsOptions
	} from '#lib/query/themes.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import type { Workspace } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import * as Avatar from '@openpost/ui/components/avatar';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Select from '@openpost/ui/components/select';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageHeader from '#lib/components/page-header.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { BUILT_IN_THEMES, type ThemeManifest, type ThemeScheme } from '@openpost/ui/themes/index';
	import type { components } from '#lib/api/types.js';
	import ThemeThumbnail from './theme-thumbnail.svelte';
	import ThemeStudioCreateDialog from './theme-studio-create-dialog.svelte';
	import { parseThemeExternalErrorMessage } from './theme-editor-presenter';
	import {
		DEFAULT_THEME_REFERENCE,
		sameThemeFamily,
		sameThemeReference,
		themeReferenceKey,
		type ThemeReference
	} from './theme-library-model';
	import {
		assignWorkspaceTheme,
		createTheme,
		hasUnpublishedChanges,
		deleteTheme,
		updateOrganizationThemeSettings,
		type ThemeScope
	} from './theme-actions';

	type ThemeSettings = components['schemas']['ThemeSettings'];
	type ThemeSummary = components['schemas']['ThemeSummary'];

	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const organizationID = $derived(workspaceCtx.currentWorkspace?.organization_id ?? '');
	const scope: ThemeScope = $derived({ workspaceID, organizationID });

	let systemDark = $state(false);
	$effect(() => {
		const query = window.matchMedia('(prefers-color-scheme: dark)');
		systemDark = query.matches;
		const onChange = (event: MediaQueryListEvent) => (systemDark = event.matches);
		query.addEventListener('change', onChange);
		return () => query.removeEventListener('change', onChange);
	});
	const scheme: ThemeScheme = $derived(
		mode.current === 'dark' || (mode.current !== 'light' && systemDark) ? 'dark' : 'light'
	);

	const settings = createQuery(() => themeSettingsOptions(workspaceID));
	// SAFETY: themeSettingsOptions is typed against the generated contract.
	const settingsData = $derived(settings.data as ThemeSettings | undefined);
	const canManageOrganization = $derived(settingsData?.can_manage_organization ?? false);

	const themesQuery = createInfiniteQuery(() => ({
		...themeOrganizationThemesInfiniteOptions(workspaceID, organizationID),
		enabled: Boolean(workspaceID && organizationID && canManageOrganization)
	}));
	const summaries: ThemeSummary[] = $derived(
		themesQuery.data?.pages.flatMap((page) => page.items) ?? []
	);
	const details = createQueries(() => ({
		queries: summaries.map((summary) =>
			themeOrganizationThemeOptions(workspaceID, organizationID, summary.reference.id)
		)
	}));
	const themes = $derived(
		summaries.map((summary, index) => {
			const detail = details[index]?.data;
			return {
				summary,
				detail,
				manifest: detail?.draft?.manifest ?? detail?.latest_published?.manifest,
				published: summary.published_revision
					? { ...summary.reference, version: summary.published_revision }
					: undefined
			};
		})
	);

	const organizationWorkspaces = $derived(
		workspaceCtx.workspaces.filter((workspace) => workspace.organization_id === organizationID)
	);
	const workspaceSettings = createQueries(() => ({
		queries: organizationWorkspaces.map((workspace) => ({
			...themeSettingsOptions(workspace.id),
			enabled: canManageOrganization
		}))
	}));

	const organizationDefault = $derived(
		settingsData?.organization_default ?? DEFAULT_THEME_REFERENCE
	);
	const locked = $derived(settingsData?.assignments_locked ?? false);

	function referenceName(reference: ThemeReference | undefined): string {
		if (!reference) return '';
		if (reference.kind === 'built_in')
			return BUILT_IN_THEMES.find((theme) => theme.id === reference.id)?.name ?? reference.id;
		const theme = themes.find((item) => item.summary.reference.id === reference.id);
		return theme?.summary.name ?? m.theme_library_heading();
	}

	// Published themes, plus any built-in theme already chosen somewhere, so every
	// current choice shows by name.
	const referenceOptions = $derived.by(() => {
		const options: { key: string; reference: ThemeReference; label: string }[] = [];
		const add = (reference: ThemeReference | undefined) => {
			if (!reference) return;
			const key = themeReferenceKey(reference);
			if (options.some((option) => option.key === key)) return;
			options.push({ key, reference, label: referenceName(reference) });
		};
		for (const theme of themes) add(theme.published);
		add(organizationDefault);
		for (const query of workspaceSettings) add(query.data?.workspace_selection ?? undefined);
		add(DEFAULT_THEME_REFERENCE);
		return options;
	});

	let busy = $state(false);
	let actionError = $state('');
	// Settings links here with `?new` to start a theme right away.
	let createOpen = $state(page.url.searchParams.has('new'));
	let deleteCandidate = $state<ThemeSummary | null>(null);
	let deleteOpen = $state(false);
	let lockOpen = $state(false);

	async function run<T>(action: () => Promise<T>, fallback: string) {
		if (busy) return;
		busy = true;
		actionError = '';
		try {
			await action();
		} catch (error) {
			actionError = parseThemeExternalErrorMessage(error, fallback);
		} finally {
			busy = false;
		}
	}

	function openTheme(themeID: string) {
		void goto(resolveAppPath(`/themes/${themeID}`));
	}

	async function create(input: { name: string; manifest: ThemeManifest }) {
		const created = await createTheme(scope, input);
		openTheme(created.summary.reference.id);
	}

	function duplicate(name: string, manifest: ThemeManifest | undefined) {
		if (!manifest) return;
		void run(async () => {
			const created = await createTheme(scope, {
				name: m.image_editor_layer_copy_name({ name }).slice(0, 80),
				manifest
			});
			openTheme(created.summary.reference.id);
		}, m.theme_library_create_failed());
	}

	function setDefault(reference: ThemeReference) {
		void run(
			() =>
				updateOrganizationThemeSettings(scope, {
					defaultReference: reference,
					assignmentsLocked: locked
				}),
			m.theme_library_default_change_failed()
		);
	}

	function assign(workspace: Workspace, key: string) {
		const reference =
			key === 'inherit'
				? null
				: (referenceOptions.find((option) => option.key === key)?.reference ?? null);
		void run(
			() => assignWorkspaceTheme(scope, workspace.id, reference),
			m.theme_library_workspace_change_failed()
		);
	}

	async function confirmDelete() {
		const candidate = deleteCandidate;
		if (!candidate) return { ok: false, message: m.theme_library_delete_unavailable() };
		try {
			await deleteTheme(scope, candidate.reference.id);
			deleteCandidate = null;
			return { ok: true };
		} catch (error) {
			return {
				ok: false,
				message: parseThemeExternalErrorMessage(error, m.theme_library_delete_failed())
			};
		}
	}

	async function confirmLock() {
		try {
			await updateOrganizationThemeSettings(scope, {
				defaultReference: organizationDefault,
				assignmentsLocked: true
			});
			return { ok: true };
		} catch (error) {
			return {
				ok: false,
				message: parseThemeExternalErrorMessage(error, m.theme_library_lock_failed())
			};
		}
	}

	function deleteGuard(summary: ThemeSummary): string {
		if (sameThemeFamily(summary.reference, organizationDefault))
			return m.theme_library_delete_default_guard();
		if (summary.assigned_workspace_count > 0) return m.theme_library_delete_assigned_guard();
		return '';
	}

	function usage(count: number) {
		return count === 0
			? m.theme_studio_unused()
			: count === 1
				? m.theme_studio_used_by_one()
				: m.theme_studio_used_by({ count });
	}

	function initials(value: string) {
		const parts = value.split(/[\s._-]+/).filter(Boolean);
		return ((parts[0]?.[0] ?? 'O') + (parts[1]?.[0] ?? '')).toUpperCase();
	}
</script>

<div class="min-h-dvh bg-background" data-testid="theme-studio">
	<div class="border-b border-border bg-background sm:sticky sm:top-0 sm:z-20">
		<div data-theme-content class="flex items-start gap-2 py-3 sm:items-center sm:gap-3">
			<Button
				size="icon"
				intent="quiet"
				class="max-sm:-mt-2"
				href={resolveAppPath('/settings?tab=appearance')}
				aria-label={m.common_back()}><ThemeIcon role="arrow-left" class="size-4" /></Button
			>
			<PageHeader title={m.theme_studio_title()} description={m.theme_studio_description()} />
		</div>
	</div>

	<main data-theme-content class="space-y-6 py-4 sm:space-y-8 sm:py-6">
		{#if settings.isError}
			<InlineNotice tone="error" message={m.theme_library_open_failed()}>
				{#snippet actions()}
					<Button intent="ordinary" onclick={() => void settings.refetch()}
						>{m.common_retry()}</Button
					>
				{/snippet}
			</InlineNotice>
		{:else if settingsData && !canManageOrganization}
			<InlineNotice tone="info" message={m.theme_studio_admins_only()}>
				{#snippet actions()}
					<Button intent="ordinary" href={resolveAppPath('/settings?tab=appearance')}
						>{m.theme_studio_back_to_appearance()}</Button
					>
				{/snippet}
			</InlineNotice>
		{/if}

		{#if actionError}
			<InlineNotice tone="error" message={actionError} />
		{/if}

		{#if canManageOrganization}
			<section class="@container space-y-3" aria-labelledby="studio-themes-heading">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<h2 id="studio-themes-heading" class="text-base font-semibold">
						{m.theme_library_organization_themes()}
					</h2>
					<Button intent="focal" onclick={() => (createOpen = true)} disabled={busy}>
						<ThemeIcon role="add" class="hidden size-4 @xs:block" />{m.theme_studio_new_theme()}
					</Button>
				</div>

				{#if themesQuery.isPending}
					<div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
						{#each [0, 1, 2] as placeholder (placeholder)}
							<div
								class="h-56 animate-pulse rounded-[var(--theme-radius-lg,var(--radius))] bg-muted"
							></div>
						{/each}
					</div>
				{:else if themes.length === 0}
					<EmptyState
						themeIconRole="appearance"
						headingLevel={3}
						title={m.theme_studio_empty_title()}
						description={m.theme_studio_empty_description()}
						size="sm"
						variant="dashed"
					/>
				{:else}
					<ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
						{#each themes as { summary, detail, manifest, published } (summary.reference.id)}
							{@const isDefault = sameThemeFamily(summary.reference, organizationDefault)}
							{@const guard = deleteGuard(summary)}
							<li
								class="group relative overflow-hidden rounded-[var(--theme-radius-lg,var(--radius))] border border-border bg-card transition-[border-color,box-shadow] focus-within:ring-2 focus-within:ring-ring hover:border-foreground/30"
								data-theme-studio-card={summary.reference.id}
							>
								<a
									href={resolveAppPath(`/themes/${summary.reference.id}`)}
									class="block focus-visible:outline-none"
									aria-label={`${m.common_edit()} ${summary.name}`}
								>
									<ThemeThumbnail
										preview={manifest?.schemes[scheme] ??
											manifest?.schemes[manifest.supportedSchemes[0] ?? 'light']}
									/>
								</a>
								<div class="flex items-start gap-2 border-t border-border px-3 py-2.5">
									<div class="min-w-0 flex-1">
										<p class="truncate text-sm font-medium">{summary.name}</p>
										<p
											class="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground"
										>
											<span
												class={[
													'rounded-[var(--theme-radius-pill,999px)] px-1.5 py-px font-medium',
													published
														? 'bg-success/12 text-success-foreground'
														: 'bg-muted text-muted-foreground'
												]}
											>
												{!published
													? m.activity_status_draft()
													: detail && hasUnpublishedChanges(detail)
														? m.theme_library_draft_changes()
														: m.activity_status_published()}
											</span>
											{#if isDefault}<span>{m.common_organization_default()}</span>{:else}<span
													>{usage(summary.assigned_workspace_count)}</span
												>{/if}
										</p>
									</div>
									<DropdownMenu.Root>
										<DropdownMenu.Trigger>
											{#snippet child({ props })}
												<Button
													{...props}
													size="icon"
													intent="quiet"
													class="-me-1 shrink-0"
													aria-label={`${m.common_more_actions()}: ${summary.name}`}
													disabled={busy}
													><ThemeIcon role="more-horizontal" class="size-4" /></Button
												>
											{/snippet}
										</DropdownMenu.Trigger>
										<DropdownMenu.Content class="w-60" align="end">
											<DropdownMenu.Item onclick={() => openTheme(summary.reference.id)}>
												<ThemeIcon role="edit" class="size-4" />{m.common_edit()}
											</DropdownMenu.Item>
											<DropdownMenu.Item
												disabled={!manifest}
												onclick={() => duplicate(summary.name, manifest)}
											>
												<ThemeIcon role="copy" class="size-4" />{m.common_duplicate()}
											</DropdownMenu.Item>
											{#if published && !isDefault}
												<DropdownMenu.Item onclick={() => setDefault(published)}>
													<ThemeIcon
														role="organization"
														class="size-4"
													/>{m.theme_studio_make_default()}
												</DropdownMenu.Item>
											{/if}
											<DropdownMenu.Separator />
											<DropdownMenu.Item
												variant="destructive"
												disabled={Boolean(guard)}
												onclick={() => {
													deleteCandidate = summary;
													deleteOpen = true;
												}}
											>
												<ThemeIcon role="delete" class="size-4" />{m.common_delete()}
											</DropdownMenu.Item>
											{#if guard}
												<p class="px-2 pb-1.5 text-xs text-muted-foreground">{guard}</p>
											{/if}
										</DropdownMenu.Content>
									</DropdownMenu.Root>
								</div>
							</li>
						{/each}
					</ul>
					{#if themesQuery.hasNextPage}
						<Button
							intent="ordinary"
							disabled={themesQuery.isFetchingNextPage}
							onclick={() => void themesQuery.fetchNextPage()}>{m.common_load_more()}</Button
						>
					{/if}
				{/if}
			</section>

			<section class="space-y-3" aria-label={m.common_workspaces()}>
				<SectionHeader
					title={m.common_workspaces()}
					description={m.theme_studio_workspaces_description()}
				/>

				<div
					class="divide-y divide-border rounded-[var(--theme-radius-lg,var(--radius))] border border-border bg-card"
				>
					<div class="flex flex-wrap items-center gap-2 p-3 sm:gap-4 sm:p-4">
						<div class="min-w-0 flex-1">
							<p class="text-sm font-medium">{m.common_organization_default()}</p>
							<p id="studio-default-description" class="mt-1 text-xs text-muted-foreground">
								{m.theme_studio_default_description()}
							</p>
						</div>
						<Select.Root
							type="single"
							value={themeReferenceKey(organizationDefault)}
							disabled={busy}
							onValueChange={(key) => {
								const option = referenceOptions.find((candidate) => candidate.key === key);
								if (option && !sameThemeReference(option.reference, organizationDefault))
									setDefault(option.reference);
							}}
						>
							<Select.Trigger
								class="w-full min-w-0 sm:w-80"
								aria-label={m.common_organization_default()}
								aria-describedby="studio-default-description"
							>
								<TruncatedText text={referenceName(organizationDefault)} />
							</Select.Trigger>
							<Select.Content>
								{#each referenceOptions as option (option.key)}
									<Select.Item value={option.key}>{option.label}</Select.Item>
								{/each}
							</Select.Content>
						</Select.Root>
					</div>

					<div
						class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-3 pt-1 pb-3 sm:gap-y-1 sm:p-4"
					>
						<p class="text-sm font-medium">{m.theme_library_lock_workspace()}</p>
						<p
							id="studio-lock-description"
							class="col-span-full row-start-2 text-xs text-muted-foreground sm:col-span-1"
						>
							{m.theme_library_lock_description()}
						</p>
						<button
							type="button"
							role="switch"
							aria-checked={locked}
							aria-label={m.theme_library_lock_label()}
							aria-describedby="studio-lock-description"
							disabled={busy}
							class="group relative col-start-2 row-start-1 h-11 w-14 rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 sm:row-span-2"
							onclick={() => {
								if (!locked) {
									lockOpen = true;
									return;
								}
								void run(
									() =>
										updateOrganizationThemeSettings(scope, {
											defaultReference: organizationDefault,
											assignmentsLocked: false
										}),
									m.theme_library_unlock_failed()
								);
							}}
						>
							<span
								class="absolute start-1 top-2 h-7 w-12 rounded-full border border-field-border bg-muted transition-colors group-aria-checked:bg-[var(--action-primary)]"
							>
								<span
									class="absolute start-1 top-1/2 size-5 -translate-y-1/2 rounded-full bg-muted-foreground transition-transform group-aria-checked:translate-x-5 group-aria-checked:bg-[var(--action-primary-foreground)] rtl:group-aria-checked:-translate-x-5"
								></span>
							</span>
						</button>
					</div>

					{#each organizationWorkspaces as workspace, index (workspace.id)}
						{@const workspaceSetting = workspaceSettings[index]?.data}
						{@const selection = workspaceSetting?.workspace_selection ?? undefined}
						{@const canAssign = Boolean(workspaceSetting?.can_manage_workspace) && !locked}
						{@const imageURL = getAuthenticatedMediaURL(workspace.avatar_url.trim())}
						<div
							class="flex flex-wrap items-center gap-2 p-3 sm:gap-3 sm:p-4"
							data-theme-studio-workspace={workspace.id}
						>
							<Avatar.Root class="size-9 rounded-md">
								{#if imageURL}<Avatar.Image src={imageURL} alt="" />{/if}
								<Avatar.Fallback class="rounded-md bg-muted text-xs"
									>{initials(workspace.name)}</Avatar.Fallback
								>
							</Avatar.Root>
							<div class="min-w-0 flex-1">
								<TruncatedText text={workspace.name} class="text-sm font-medium" />
								{#if workspaceSetting && !workspaceSetting.can_manage_workspace}
									<p class="text-xs text-muted-foreground">
										{m.theme_studio_workspace_admin_only()}
									</p>
								{:else if locked}
									<p class="text-xs text-muted-foreground">{m.theme_error_assignment_locked()}</p>
								{/if}
							</div>
							<Select.Root
								type="single"
								value={selection ? themeReferenceKey(selection) : 'inherit'}
								disabled={busy || !canAssign}
								onValueChange={(key) => key && assign(workspace, key)}
							>
								<Select.Trigger
									class="w-full min-w-0 sm:w-80"
									aria-label={m.theme_studio_workspace_theme({ workspace: workspace.name })}
								>
									<TruncatedText
										text={selection
											? referenceName(selection)
											: m.theme_studio_follow_default({ name: referenceName(organizationDefault) })}
									/>
								</Select.Trigger>
								<Select.Content>
									<Select.Item value="inherit"
										>{m.theme_studio_follow_default({
											name: referenceName(organizationDefault)
										})}</Select.Item
									>
									<Select.Separator />
									{#each referenceOptions as option (option.key)}
										<Select.Item value={option.key}>{option.label}</Select.Item>
									{/each}
								</Select.Content>
							</Select.Root>
						</div>
					{/each}
				</div>
			</section>
		{/if}
	</main>
</div>

<ThemeStudioCreateDialog
	bind:open={createOpen}
	organizationThemes={themes.flatMap((theme) =>
		theme.manifest ? [{ id: theme.summary.reference.id, manifest: theme.manifest }] : []
	)}
	{scheme}
	onCreate={create}
/>

<DestructiveConfirmDialog
	bind:open={deleteOpen}
	title={deleteCandidate
		? m.theme_library_delete_title({ name: deleteCandidate.name })
		: m.theme_library_delete_fallback_title()}
	description={m.theme_library_delete_description()}
	confirmLabel={m.theme_library_delete_theme()}
	onConfirm={confirmDelete}
/>

<DestructiveConfirmDialog
	bind:open={lockOpen}
	mark="stop"
	title={m.theme_library_lock_title()}
	description={m.theme_library_lock_confirm_description()}
	confirmLabel={m.theme_library_lock_confirm()}
	onConfirm={confirmLock}
/>
