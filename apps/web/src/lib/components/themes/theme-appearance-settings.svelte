<script lang="ts">
	import { createQueries, createQuery } from '@tanstack/svelte-query';
	import { mode } from 'mode-watcher';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import {
		themeAvailableThemeOptions,
		themeAvailableThemesOptions,
		themeSettingsOptions
	} from '#lib/query/themes.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import PageLoading from '#lib/components/page-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ThemeLibrary from './theme-library.svelte';
	import { assignWorkspaceTheme } from './theme-actions';
	import type { ThemeLibraryItem } from './theme-library-types';
	import type { ThemeReference } from './theme-library-model';
	import type { components } from '#lib/api/types.js';

	type ThemeSettings = components['schemas']['ThemeSettings'];

	let workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	let organizationID = $derived(workspaceCtx.currentWorkspace?.organization_id ?? '');

	// Theme editing lives in Theme Studio; keep old editor links working.
	$effect(() => {
		const themeID = page.url.searchParams.get('theme');
		if (themeID)
			void goto(resolveAppPath(`/themes/${encodeURIComponent(themeID)}`), { replaceState: true });
	});

	// Previews follow the user's effective light or dark scheme.
	let systemDark = $state(false);
	$effect(() => {
		const query = window.matchMedia('(prefers-color-scheme: dark)');
		systemDark = query.matches;
		const onChange = (event: MediaQueryListEvent) => (systemDark = event.matches);
		query.addEventListener('change', onChange);
		return () => query.removeEventListener('change', onChange);
	});
	let preferredMode = $derived(mode.current ?? 'system');
	let scheme: 'light' | 'dark' = $derived(
		preferredMode === 'dark' || (preferredMode === 'system' && systemDark) ? 'dark' : 'light'
	);

	const settings = createQuery(() => themeSettingsOptions(workspaceID));
	const available = createQuery(() => themeAvailableThemesOptions(workspaceID));

	// SAFETY: the settings query is typed by themeSettingsOptions against the generated contract.
	let settingsData = $derived(settings.data as ThemeSettings | undefined);
	let canManageOrganization = $derived(settingsData?.can_manage_organization ?? false);
	let canManageWorkspace = $derived(settingsData?.can_manage_workspace ?? false);

	const publishedThemes = $derived(
		(available.data?.items ?? []).filter(
			(summary) => summary.reference.kind === 'custom' && summary.published_revision
		)
	);
	const previews = createQueries(() => ({
		queries: publishedThemes.map((summary) =>
			themeAvailableThemeOptions(workspaceID, summary.reference.id, summary.published_revision!)
		)
	}));
	const libraryItems = $derived(
		publishedThemes.flatMap((summary, index): ThemeLibraryItem[] => {
			const preview = previews[index]?.data;
			return preview
				? [
						{
							manifest: preview.manifest,
							reference: summary.reference,
							source: 'organization',
							state: 'published',
							assignedWorkspaces: summary.assigned_workspace_count
						}
					]
				: [];
		})
	);
	const failedPreviewCount = $derived(previews.filter((preview) => preview.isError).length);

	let pendingMutations = $state(0);
	let busy = $derived(!settingsData || pendingMutations > 0);

	async function assign(reference: ThemeReference | null) {
		pendingMutations += 1;
		try {
			await assignWorkspaceTheme({ workspaceID, organizationID }, workspaceID, reference);
		} finally {
			pendingMutations -= 1;
		}
	}
</script>

{#if !settingsData && settings.isPending}
	<PageLoading layout="settings" label={m.common_loading()} />
{/if}

{#if settings.isError}
	<InlineNotice tone="error" message={m.settings_workspace_load_failed()}>
		{#snippet actions()}
			<Button intent="ordinary" onclick={() => void settings.refetch()}>{m.common_retry()}</Button>
		{/snippet}
	</InlineNotice>
{/if}
{#if available.isError}
	<InlineNotice tone="error" message={m.theme_library_open_failed()}>
		{#snippet actions()}
			<Button intent="ordinary" onclick={() => void available.refetch()}>{m.common_retry()}</Button>
		{/snippet}
	</InlineNotice>
{/if}

{#if settingsData}
	{#if failedPreviewCount > 0}
		<InlineNotice tone="warning" message={m.theme_library_preview_failed()}>
			{#snippet actions()}
				<Button
					intent="ordinary"
					onclick={() => {
						for (const preview of previews) if (preview.isError) void preview.refetch();
					}}>{m.common_retry()}</Button
				>
			{/snippet}
		</InlineNotice>
	{/if}
	{#key workspaceID}
		<ThemeLibrary
			organizationThemes={libraryItems}
			selectedReference={settingsData.effective_selection ?? undefined}
			workspaceReference={settingsData.workspace_selection ?? undefined}
			organizationDefaultReference={settingsData.organization_default ?? undefined}
			workspaceSelectionLocked={settingsData.assignments_locked ?? false}
			{scheme}
			{canManageOrganization}
			{canManageWorkspace}
			{busy}
			onSelect={canManageWorkspace ? (reference) => assign(reference) : undefined}
			onInherit={canManageWorkspace ? () => assign(null) : undefined}
		/>
	{/key}
{/if}
