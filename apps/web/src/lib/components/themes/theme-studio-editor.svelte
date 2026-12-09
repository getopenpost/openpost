<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import {
		themeOrganizationThemeOptions,
		themeRevisionsOptions,
		themeSettingsOptions
	} from '#lib/query/themes.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import AppLoading from '#lib/components/app-loading.svelte';
	import type { components } from '#lib/api/types.js';
	import ThemeEditor from './theme-editor.svelte';
	import {
		hasUnpublishedChanges,
		publishTheme,
		removeThemeResource,
		rollbackTheme,
		saveThemeDraft,
		themeResourcePreviewURL,
		uploadThemeFont,
		type ThemeScope
	} from './theme-actions';

	interface Props {
		themeID: string;
	}

	let { themeID }: Props = $props();

	type ThemeSettings = components['schemas']['ThemeSettings'];

	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const organizationID = $derived(workspaceCtx.currentWorkspace?.organization_id ?? '');
	const scope: ThemeScope = $derived({ workspaceID, organizationID });

	const settings = createQuery(() => themeSettingsOptions(workspaceID));
	// SAFETY: themeSettingsOptions is typed against the generated contract.
	const canManage = $derived(
		(settings.data as ThemeSettings | undefined)?.can_manage_organization ?? false
	);
	const detailQuery = createQuery(() => ({
		...themeOrganizationThemeOptions(workspaceID, organizationID, themeID),
		enabled: Boolean(workspaceID && organizationID && themeID && canManage)
	}));
	const revisionsQuery = createQuery(() => ({
		...themeRevisionsOptions(workspaceID, organizationID, themeID),
		enabled: Boolean(workspaceID && organizationID && themeID && canManage)
	}));

	const detail = $derived(detailQuery.data);
	const draftManifest = $derived(detail?.draft?.manifest);
	let busy = $state(false);

	const status = $derived.by(() => {
		const summary = detail?.summary;
		if (!summary?.published_revision) return m.activity_status_draft();
		if (detail && hasUnpublishedChanges(detail)) return m.theme_library_draft_changes();
		return m.theme_studio_published_revision({ revision: summary.published_revision });
	});

	const revisions = $derived(
		(revisionsQuery.data?.items ?? []).map((revision) => ({
			revision: revision.revision,
			label: m.common_revision({ revision: revision.revision }),
			publishedAt: revision.published_at,
			current: detail?.summary.published_revision === revision.revision
		}))
	);

	async function withBusy<T>(action: () => Promise<T>): Promise<T> {
		busy = true;
		try {
			return await action();
		} finally {
			busy = false;
		}
	}

	function current() {
		if (!detail) throw new Error(m.theme_library_open_failed());
		return detail;
	}

	function close() {
		void goto(resolveAppPath('/themes'));
	}
</script>

{#if detail && draftManifest}
	<ThemeEditor
		initialTheme={draftManifest}
		baselineTheme={detail.latest_published?.manifest}
		{revisions}
		{status}
		canPublish={canManage}
		{busy}
		previewResourceURL={(resourceID) => themeResourcePreviewURL(organizationID, resourceID)}
		onSave={(manifest) =>
			withBusy(async () => {
				await saveThemeDraft(scope, current(), manifest);
			})}
		onPublish={(manifest) =>
			withBusy(async () => {
				await publishTheme(scope, current(), manifest);
			})}
		onRollback={(revision) => withBusy(() => rollbackTheme(scope, current(), revision))}
		onReload={async () => {
			const result = await detailQuery.refetch();
			const manifest = result.data?.draft?.manifest;
			if (!manifest) throw new Error(m.theme_editor_reload_failed());
			return manifest;
		}}
		onUploadFont={(file, input, draft) =>
			withBusy(() => uploadThemeFont(scope, current(), file, input, draft))}
		onRemoveResource={(resourceID, draft) =>
			withBusy(() => removeThemeResource(scope, current(), resourceID, draft))}
		onClose={close}
	/>
{:else if settings.isError || detailQuery.isError || (settings.data && !canManage)}
	<div class="flex min-h-dvh items-center justify-center px-4">
		<InlineNotice
			tone="error"
			class="w-full max-w-lg"
			message={settings.data && !canManage
				? m.theme_studio_admins_only()
				: m.theme_library_open_failed()}
		>
			{#snippet actions()}
				<Button intent="ordinary" href={resolveAppPath('/themes')}>{m.common_back()}</Button>
			{/snippet}
		</InlineNotice>
	</div>
{:else}
	<AppLoading label={m.common_loading()} />
{/if}
