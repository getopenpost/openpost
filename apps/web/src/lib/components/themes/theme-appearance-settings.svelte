<script lang="ts">
	import { createQueries, createQuery } from '@tanstack/svelte-query';
	import { mode } from 'mode-watcher';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		themeAvailableThemeOptions,
		themeAvailableThemesOptions,
		themeSettingsOptions
	} from '#lib/query/themes.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import PageLoading from '#lib/components/page-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ThemeImportDialog, { type IncomingTheme } from './theme-import-dialog.svelte';
	import ThemeLibrary from './theme-library.svelte';
	import { assignWorkspaceTheme } from './theme-actions';
	import type { ThemeLibraryItem } from './theme-library-types';
	import type { ThemeReference } from './theme-library-model';
	import type { components } from '#lib/api/types.js';
	import { themeTryOn } from '#lib/themes/try-on.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { readThemeCode, type ThemeManifest } from '@openpost/ui/themes/index';

	type ThemeSettings = components['schemas']['ThemeSettings'];

	let workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	let organizationID = $derived(workspaceCtx.currentWorkspace?.organization_id ?? '');

	const scheme = $derived(mode.current === 'dark' ? 'dark' : 'light');

	let importOpen = $state(false);
	let incoming = $state.raw<IncomingTheme>();
	let sentProblem = $state('');

	// ui.openpo.st sends a theme after the "#", so it never reaches a server. It is taken once.
	let taken = '';
	$effect(() => {
		const sent = new URLSearchParams(page.url.hash.slice(1));
		const code = sent.get('theme') ?? '';
		if (code === taken || !settingsData) return;
		taken = code;
		if (!code) return;
		const url = new URL(page.url.href);
		url.hash = '';
		void goto(url, { replace: true, reset: false });
		if (!settingsData.can_manage_organization) {
			sentProblem = m.theme_import_admins_only();
			return;
		}
		readThemeCode(code)
			.then((file) => {
				incoming = { file, themeID: sent.get('id') ?? undefined };
				importOpen = true;
			})
			.catch(() => (sentProblem = m.theme_import_not_a_theme()));
	});

	const settings = createQuery(() => themeSettingsOptions(workspaceID));
	const available = createQuery(() => themeAvailableThemesOptions(workspaceID));

	// SAFETY: the settings query is typed by themeSettingsOptions against the generated contract.
	let settingsData = $derived(settings.data as ThemeSettings | undefined);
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

	// Uploaded fonts and images are read through the published revision that owns them.
	function wearable(manifest: ThemeManifest): ThemeManifest {
		const summary = publishedThemes.find((item) => item.reference.id === manifest.id);
		if (!summary) return manifest;
		const query = new URLSearchParams({
			workspace_id: workspaceID,
			theme_id: manifest.id,
			revision: String(summary.published_revision)
		});
		const resource = <T extends { id: string; sourceUrl: string }>(item: T): T => ({
			...item,
			sourceUrl: `/api/v1/theme-assets/${encodeURIComponent(item.id)}/content?${query}`
		});
		return {
			...manifest,
			revision: String(summary.published_revision),
			fonts: manifest.fonts.map(resource),
			assets: manifest.assets.map(resource)
		};
	}

	function tryOn(manifest: ThemeManifest | null) {
		if (manifest) themeTryOn.show(workspaceID, wearable(manifest));
		else themeTryOn.clear();
	}

	async function assign(reference: ThemeReference | null, manifest: ThemeManifest) {
		const target = workspaceID;
		const session = captureQueryMutationSession();
		const current = () =>
			workspaceCtx.currentWorkspace?.id === target && queryMutationSessionIsCurrent(session);
		const scope = { workspaceID: target, organizationID };
		const before = settingsData?.workspace_selection ?? null;
		const worn = wearable(manifest);
		themeTryOn.show(target, worn);
		const preview = themeTryOn.current;
		try {
			await assignWorkspaceTheme(scope, target, reference);
			if (!current()) return;
			// A newer choice may already be on the page.
			if (themeTryOn.current === preview) themeTryOn.keep(target, worn);
		} catch (error) {
			if (themeTryOn.current === preview) themeTryOn.clear();
			throw error;
		}
		showToast(m.theme_library_changed({ theme: manifest.name }), 'success', {
			actionLabel: m.common_undo(),
			onAction: async () => {
				if (!current()) return;
				try {
					await assignWorkspaceTheme(scope, target, before);
					if (current() && themeTryOn.current?.manifest === worn) themeTryOn.clear();
				} catch (error) {
					showToast(toUserMessage(error, m.theme_library_workspace_change_failed()), 'error');
				}
			}
		});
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

{#if sentProblem}
	<InlineNotice tone="error" message={sentProblem} onDismiss={() => (sentProblem = '')} />
{/if}
{#if settingsData}
	{#if failedPreviewCount > 0}
		<InlineNotice tone="warning" message={m.theme_library_preview_failed()}>
			{#snippet actions()}
				<Button
					intent="ordinary"
					onclick={() => {
						for (const preview of previews) if (preview.isError) void preview.refetch();
					}}
				>
					{m.common_retry()}
				</Button>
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
			{canManageWorkspace}
			onImport={settingsData.can_manage_organization ? () => (importOpen = true) : undefined}
			onSelect={canManageWorkspace ? assign : undefined}
			onTry={tryOn}
		/>
		{#if settingsData.can_manage_organization}
			<ThemeImportDialog
				bind:open={importOpen}
				bind:incoming
				scope={{ workspaceID, organizationID }}
				workspaceName={workspaceCtx.currentWorkspace?.name ?? ''}
				canUse={canManageWorkspace && !settingsData.assignments_locked}
				wornID={settingsData.effective_selection?.id}
			/>
		{/if}
	{/key}
{/if}
