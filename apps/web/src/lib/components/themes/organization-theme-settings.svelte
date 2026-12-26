<script lang="ts">
	import { createQueries, createQuery } from '@tanstack/svelte-query';
	import { mode } from 'mode-watcher';
	import * as Select from '@openpost/ui/components/select';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { BUILT_IN_THEMES } from '@openpost/ui/themes/index';
	import type { components } from '#lib/api/types.js';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
	import SettingGroup from '#lib/components/setting-group.svelte';
	import SettingRow from '#lib/components/setting-row.svelte';
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { themeOrganizationThemeOptions, themeSettingsOptions } from '#lib/query/themes.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { organizationThemes } from './organization-theme-list.svelte.ts';
	import {
		assignWorkspaceTheme,
		deleteTheme,
		hasUnpublishedChanges,
		publishTheme,
		updateOrganizationThemeSettings,
		type ThemeScope
	} from './theme-actions';
	import {
		DEFAULT_THEME_REFERENCE,
		sameThemeFamily,
		sameThemeReference,
		themeReferenceKey,
		themeUsage,
		type ThemeReference
	} from './theme-library-model';
	import ThemeThumbnail from './theme-thumbnail.svelte';
	import { downloadTheme, editThemeURL, UI_SITE } from './ui-site';

	/**
	 * The themes an organization made, and which one each of its workspaces wears. Making and
	 * changing them happens on ui.openpo.st; they come back through Settings, Theme.
	 */
	type Theme = components['schemas']['Theme'];
	type ThemeSummary = components['schemas']['ThemeSummary'];

	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const organizationID = $derived(workspaceCtx.currentWorkspace?.organization_id ?? '');
	const scope: ThemeScope = $derived({ workspaceID, organizationID });
	const scheme = $derived(mode.current === 'dark' ? 'dark' : 'light');

	const settings = createQuery(() => themeSettingsOptions(workspaceID));
	const canManage = $derived(settings.data?.can_manage_organization ?? false);
	const organizationDefault = $derived(
		settings.data?.organization_default ?? DEFAULT_THEME_REFERENCE
	);
	const locked = $derived(settings.data?.assignments_locked ?? false);

	const summaries = organizationThemes(
		() => scope,
		() => canManage
	);
	const details = createQueries(() => ({
		queries: summaries.items.map((summary) =>
			themeOrganizationThemeOptions(workspaceID, organizationID, summary.reference.id)
		)
	}));
	const themes = $derived(
		summaries.items.map((summary, index) => ({ summary, theme: details[index]?.data }))
	);

	const workspaces = $derived(
		workspaceCtx.workspaces.filter((workspace) => workspace.organization_id === organizationID)
	);
	const workspaceSettings = createQueries(() => ({
		queries: workspaces.map((workspace) => ({
			...themeSettingsOptions(workspace.id),
			enabled: canManage
		}))
	}));

	const published = (summary: ThemeSummary): ThemeReference | undefined =>
		summary.published_revision
			? { ...summary.reference, version: summary.published_revision }
			: undefined;

	function referenceName(reference: ThemeReference): string {
		if (reference.kind === 'built_in')
			return BUILT_IN_THEMES.find((theme) => theme.id === reference.id)?.name ?? reference.id;
		return (
			summaries.items.find((summary) => summary.reference.id === reference.id)?.name ??
			m.theme_library_heading()
		);
	}

	// The organization's own themes, plus any built-in one already chosen somewhere, so every
	// current choice shows by name.
	const options = $derived.by(() => {
		const byKey = new Map<string, { reference: ThemeReference; label: string }>();
		const add = (reference: ThemeReference | null | undefined) => {
			if (reference)
				byKey.set(themeReferenceKey(reference), { reference, label: referenceName(reference) });
		};
		for (const summary of summaries.items) add(published(summary));
		add(organizationDefault);
		for (const query of workspaceSettings) add(query.data?.workspace_selection);
		add(DEFAULT_THEME_REFERENCE);
		return byKey;
	});

	let busy = $state(false);
	let problem = $state('');
	let deleting = $state.raw<ThemeSummary | null>(null);
	let deleteOpen = $state(false);
	let lockOpen = $state(false);

	async function run<Result>(action: () => Promise<Result>, fallback: string) {
		if (busy) return;
		busy = true;
		problem = '';
		try {
			await action();
		} catch (error) {
			problem = toUserMessage(error, fallback);
		} finally {
			busy = false;
		}
	}

	const saveDefaults = (defaultReference: ThemeReference, assignmentsLocked: boolean) =>
		updateOrganizationThemeSettings(scope, { defaultReference, assignmentsLocked });

	function setDefault(reference: ThemeReference) {
		void run(() => saveDefaults(reference, locked), m.theme_library_default_change_failed());
	}

	function assign(target: string, key: string) {
		void run(
			() => assignWorkspaceTheme(scope, target, options.get(key)?.reference ?? null),
			m.theme_library_workspace_change_failed()
		);
	}

	async function edit(theme: Theme) {
		const manifest = theme.draft?.manifest ?? theme.latest_published?.manifest;
		if (!manifest) return;
		// The tab opens inside the press, because a browser blocks one that opens after a wait.
		const tab = window.open('about:blank', '_blank');
		const url = await editThemeURL(manifest, theme.summary.reference.id);
		if (!tab) return location.assign(url);
		tab.opener = null;
		tab.location.replace(url);
	}

	async function confirmed<Result>(action: () => Promise<Result>, fallback: string) {
		try {
			await action();
			return { ok: true };
		} catch (error) {
			return { ok: false, message: toUserMessage(error, fallback) };
		}
	}

	function guard(summary: ThemeSummary): string {
		if (sameThemeFamily(summary.reference, organizationDefault))
			return m.theme_library_delete_default_guard();
		return summary.assigned_workspace_count > 0 ? m.theme_library_delete_assigned_guard() : '';
	}

	function standing(summary: ThemeSummary, detail: Theme | undefined): string {
		const usage = sameThemeFamily(summary.reference, organizationDefault)
			? m.common_organization_default()
			: themeUsage(summary.assigned_workspace_count);
		if (!summary.published_revision) return m.activity_status_draft();
		return detail && hasUnpublishedChanges(detail)
			? `${m.theme_library_draft_changes()} · ${usage}`
			: usage;
	}

	function entries(summary: ThemeSummary, theme: Theme | undefined): ObjectMenuEntry[] {
		const reference = published(summary);
		const draft = theme?.draft?.manifest;
		const manifest = draft ?? theme?.latest_published?.manifest;
		const list: ObjectMenuEntry[] = [];
		if (theme && manifest) {
			list.push({
				kind: 'item',
				id: 'edit',
				label: m.common_edit(),
				icon: 'external-link',
				run: () => void edit(theme)
			});
			if (draft && (!reference || hasUnpublishedChanges(theme)))
				list.push({
					kind: 'item',
					id: 'publish',
					label: m.theme_editor_publish(),
					icon: 'check',
					run: () =>
						void run(() => publishTheme(scope, theme, draft), m.theme_editor_publish_failed())
				});
		}
		if (reference && !sameThemeReference(reference, organizationDefault))
			list.push({
				kind: 'item',
				id: 'default',
				label: m.theme_studio_make_default(),
				icon: 'organization',
				run: () => setDefault(reference)
			});
		if (manifest)
			list.push({
				kind: 'item',
				id: 'download',
				label: m.common_download(),
				icon: 'download',
				run: () =>
					void run(() => downloadTheme(manifest, organizationID), m.theme_library_open_failed())
			});
		const reason = guard(summary);
		list.push(
			{ kind: 'separator', id: 'before-delete' },
			{
				kind: 'item',
				id: 'delete',
				label: m.common_delete(),
				icon: 'delete',
				destructive: true,
				disabled: Boolean(reason),
				reason: reason || undefined,
				run: () => {
					deleting = summary;
					deleteOpen = true;
				}
			}
		);
		return list;
	}
</script>

{#if canManage}
	<div class="space-y-8" data-testid="organization-themes">
		<SettingGroup id="themes" title={m.theme_library_heading()}>
			{#snippet actions()}
				<Button variant="outline" size="sm" href={UI_SITE} target="_blank" rel="noopener">
					{m.theme_library_make_own()}<ThemeIcon role="external-link" class="size-3.5" />
				</Button>
			{/snippet}
			{#if problem}<InlineNotice tone="error" size="compact" message={problem} />{/if}
			{#if summaries.failed}
				<InlineNotice tone="error" message={m.theme_library_open_failed()}>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={summaries.retry}>{m.common_retry()}</Button
						>
					{/snippet}
				</InlineNotice>
			{:else if themes.length > 0}
				<ItemList aria-busy={busy}>
					{#each themes as { summary, theme } (summary.reference.id)}
						{@const manifest = theme?.draft?.manifest ?? theme?.latest_published?.manifest}
						<ItemRow
							entries={() => entries(summary, theme)}
							menuLabel={`${m.common_more_actions()}: ${summary.name}`}
							data-theme-row={summary.reference.id}
						>
							{#snippet leading()}
								<div class="w-20 overflow-hidden rounded-md border border-border">
									<ThemeThumbnail
										preview={manifest?.schemes[scheme] ??
											manifest?.schemes[manifest.supportedSchemes[0] ?? 'light']}
									/>
								</div>
							{/snippet}
							{#snippet title()}<TruncatedText text={summary.name} dir="auto" />{/snippet}
							{#snippet detail()}{standing(summary, theme)}{/snippet}
						</ItemRow>
					{/each}
				</ItemList>
			{/if}
		</SettingGroup>

		<SettingGroup title={m.common_workspaces()}>
			<SettingRow
				for="theme-default"
				label={m.common_organization_default()}
				description={m.theme_studio_default_description()}
			>
				<Select.Root
					type="single"
					value={themeReferenceKey(organizationDefault)}
					disabled={busy}
					onValueChange={(key) => {
						const option = options.get(key);
						if (option && !sameThemeReference(option.reference, organizationDefault))
							setDefault(option.reference);
					}}
				>
					<Select.Trigger id="theme-default" class="w-full">
						<TruncatedText text={referenceName(organizationDefault)} />
					</Select.Trigger>
					<Select.Content>
						{#each options as [key, option] (key)}
							<Select.Item value={key}>{option.label}</Select.Item>
						{/each}
					</Select.Content>
				</Select.Root>
			</SettingRow>
			<SettingSwitch
				id="theme-lock"
				label={m.theme_library_lock_workspace()}
				description={m.theme_library_lock_description()}
				{busy}
				bind:checked={
					() => locked,
					(next) => {
						if (next) lockOpen = true;
						else
							void run(
								() => saveDefaults(organizationDefault, false),
								m.theme_library_unlock_failed()
							);
					}
				}
			/>
			{#if !locked}
				{#each workspaces as workspace, index (workspace.id)}
					{@const own = workspaceSettings[index]?.data}
					{@const selection = own?.workspace_selection ?? undefined}
					<SettingRow
						for={`theme-for-${workspace.id}`}
						label={workspace.name}
						description={own && !own.can_manage_workspace
							? m.theme_studio_workspace_admin_only()
							: undefined}
					>
						<Select.Root
							type="single"
							value={selection ? themeReferenceKey(selection) : 'inherit'}
							disabled={busy || !own?.can_manage_workspace}
							onValueChange={(key) => key && assign(workspace.id, key)}
						>
							<Select.Trigger
								id={`theme-for-${workspace.id}`}
								class="w-full"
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
								{#each options as [key, option] (key)}
									<Select.Item value={key}>{option.label}</Select.Item>
								{/each}
							</Select.Content>
						</Select.Root>
					</SettingRow>
				{/each}
			{/if}
		</SettingGroup>
	</div>

	<DestructiveConfirmDialog
		bind:open={deleteOpen}
		title={m.theme_library_delete_title({ name: deleting?.name ?? '' })}
		description={m.theme_library_delete_description()}
		confirmLabel={m.theme_library_delete_theme()}
		onConfirm={() =>
			confirmed(async () => {
				if (deleting) await deleteTheme(scope, deleting.reference.id);
			}, m.theme_library_delete_failed())}
	/>
	<DestructiveConfirmDialog
		bind:open={lockOpen}
		mark="stop"
		title={m.theme_library_lock_title()}
		description={m.theme_library_lock_confirm_description()}
		confirmLabel={m.theme_library_lock_confirm()}
		onConfirm={() =>
			confirmed(() => saveDefaults(organizationDefault, true), m.theme_library_lock_failed())}
	/>
{/if}
