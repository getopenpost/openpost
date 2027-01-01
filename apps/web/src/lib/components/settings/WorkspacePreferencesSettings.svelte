<script lang="ts">
	import * as Avatar from '@openpost/ui/components/avatar';
	import * as Select from '@openpost/ui/components/select';
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import { Input } from '@openpost/ui/components/input';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import MediaPicker from '#lib/components/media-picker.svelte';
	import SettingGroup from '#lib/components/setting-group.svelte';
	import SettingRow from '#lib/components/setting-row.svelte';
	import SettingsSaveBar from '#lib/components/settings-save-bar.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { workspaceDeletionPreviewQueryOptions } from '@openpost/query-catalog';
	import { toUserMessage } from '#lib/errors.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { queryImageEditorBrandKit } from '#lib/query/image-editor.ts';
	import { workspaceSettingsQueryAPI } from '#lib/query/workspace-settings.ts';
	import type { ImageEditorBrandKit } from '#lib/image-editor/types.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { workspaceInitials } from '#lib/workspace-initials.ts';
	import { validateWorkspaceName } from '#lib/workspace-name.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { m } from '#lib/paraglide/messages.js';
	import CommentTriageSettings from './CommentTriageSettings.svelte';
	import MediaGenerationSettings from './MediaGenerationSettings.svelte';
	import TimezoneSelect from '#lib/components/timezone-select.svelte';

	let {
		onDelete
	}: {
		onDelete: () => void;
	} = $props();
	let imagePickerOpen = $state(false);
	let brandColors = $state.raw<ImageEditorBrandKit['colors']>([]);
	let loadedWorkspaceID = '';
	let requestSequence = 0;
	let saving = $state(false);
	let nameTouched = $state(false);
	const unsavedChanges = getOptionalUnsavedChanges();
	const isAdmin = $derived(workspaceCtx.currentWorkspace?.role === 'admin');
	const deletionPreviewQuery = createQuery(() => {
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		return {
			...workspaceDeletionPreviewQueryOptions(workspaceSettingsQueryAPI, workspaceID),
			enabled: isAdmin && Boolean(workspaceID)
		};
	});
	const deletionBlockers = $derived(
		(isAdmin ? (deletionPreviewQuery.data?.blockers ?? []) : []).map((blocker) =>
			blocker.code === 'final_workspace'
				? m.workspace_delete_blocker_final_workspace()
				: blocker.code === 'active_billing'
					? m.workspace_delete_blocker_active_billing()
					: blocker.code === 'pending_external_writes'
						? m.workspace_delete_blocker_pending_external_writes()
						: m.workspace_delete_blocker_pending_cleanup()
		)
	);

	const { name, error: nameError } = $derived(validateWorkspaceName(workspaceCtx.settings.name));

	async function loadBrandColors(workspaceID: string) {
		const sequence = ++requestSequence;
		loadedWorkspaceID = workspaceID;
		brandColors = [];
		const kit = await queryImageEditorBrandKit(workspaceID).catch(() => null);
		if (sequence !== requestSequence) return;
		brandColors = kit?.colors ?? [];
	}

	async function saveSettings() {
		nameTouched = true;
		if (!isAdmin || nameError || saving) return;
		saving = true;
		try {
			const settings: Partial<typeof workspaceCtx.settings> = {
				name,
				avatar_url: workspaceCtx.settings.avatar_url,
				color: workspaceCtx.settings.color,
				timezone: workspaceCtx.settings.timezone,
				week_start: workspaceCtx.settings.week_start
			};
			if (
				workspaceCtx.settings.require_client_review !==
				workspaceCtx.savedSettings.require_client_review
			) {
				settings.require_client_review = workspaceCtx.settings.require_client_review;
			}
			if (
				workspaceCtx.settings.allow_review_links !== workspaceCtx.savedSettings.allow_review_links
			) {
				settings.allow_review_links = workspaceCtx.settings.allow_review_links;
			}
			if (
				workspaceCtx.settings.approver_review_only !==
				workspaceCtx.savedSettings.approver_review_only
			) {
				settings.approver_review_only = workspaceCtx.settings.approver_review_only;
			}
			await workspaceCtx.saveSettings(settings);
			nameTouched = false;
			showToast(m.settings_saved(), 'success');
		} catch (cause) {
			showToast(toUserMessage(cause, m.workspace_settings_save_failed()), 'error');
		} finally {
			saving = false;
		}
	}

	function discardSettings() {
		workspaceCtx.discardSettings();
		nameTouched = false;
	}

	function selectWorkspaceImage(mediaIDs: string[]): boolean {
		const mediaID = mediaIDs[0];
		if (!mediaID) return false;
		workspaceCtx.settings.avatar_url = `/media/${mediaID}`;
		return true;
	}

	$effect(() => {
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		if (workspaceID && workspaceID !== loadedWorkspaceID) void loadBrandColors(workspaceID);
	});

	$effect(() => {
		unsavedChanges?.set(
			'workspace-settings',
			workspaceCtx.settingsDirty,
			m.settings_unsaved_changes(),
			{ onDiscard: discardSettings }
		);
		return () => unsavedChanges?.clear('workspace-settings');
	});
</script>

{#if imagePickerOpen}
	<MediaPicker
		bind:open={imagePickerOpen}
		workspaceId={workspaceCtx.currentWorkspace?.id ?? ''}
		accept={['image/*']}
		maxSelection={1}
		multiple={false}
		purpose="media_library"
		showCreate={false}
		initialMode="upload"
		autoConfirmUploads={true}
		title={m.settings_workspace_image_url()}
		onConfirm={selectWorkspaceImage}
	/>
{/if}

<form
	class="@container"
	novalidate
	onsubmit={(event) => {
		event.preventDefault();
		void saveSettings();
	}}
>
	{#if !isAdmin}
		<InlineNotice tone="info" message={m.settings_workspace_admin_only()} class="mb-6" />
	{/if}
	<!-- Read-only for non-admins, and while saving: the store writes back what it sent. -->
	<fieldset disabled={!isAdmin || saving} class="m-0 min-w-0 space-y-10 border-0 p-0">
		<SettingGroup id="workspace">
			<SettingRow id="workspace-image" label={m.settings_workspace_image_url()}>
				<div class="flex items-center gap-2">
					<Avatar.Root class="size-10">
						{#if workspaceCtx.settings.avatar_url}
							<Avatar.Image
								src={getAuthenticatedMediaURL(workspaceCtx.settings.avatar_url)}
								alt={workspaceCtx.currentWorkspace?.name || m.settings_workspace()}
							/>
						{/if}
						<Avatar.Fallback class="text-sm font-semibold">
							{workspaceInitials(workspaceCtx.settings.name)}
						</Avatar.Fallback>
					</Avatar.Root>
					<Button
						type="button"
						variant="outline"
						size="sm"
						multiline
						onclick={() => (imagePickerOpen = true)}
					>
						{m.settings_change_workspace_image()}
					</Button>
					{#if workspaceCtx.settings.avatar_url}
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onclick={() => (workspaceCtx.settings.avatar_url = '')}
						>
							{m.common_remove()}
						</Button>
					{/if}
				</div>
			</SettingRow>
			<SettingRow
				for="workspace-name-input"
				label={m.common_workspace_name()}
				error={nameTouched ? nameError : ''}
			>
				<Input
					id="workspace-name-input"
					required
					aria-describedby={nameTouched && nameError ? 'workspace-name-input-error' : undefined}
					aria-invalid={nameTouched && nameError ? true : undefined}
					bind:value={workspaceCtx.settings.name}
					oninput={() => (nameTouched = true)}
					onblur={() => (nameTouched = true)}
				/>
			</SettingRow>
			<SettingRow for="workspace-color" label={m.settings_workspace_color()}>
				<ColorPicker
					id="workspace-color"
					label={m.settings_workspace_color()}
					value={workspaceCtx.settings.color}
					disabled={!isAdmin || saving}
					{brandColors}
					onChange={(color) => (workspaceCtx.settings.color = color)}
				/>
			</SettingRow>
			<SettingRow for="timezone-select" label={m.common_timezone()}>
				<TimezoneSelect
					id="timezone-select"
					triggerClass="min-h-fit w-full text-start whitespace-normal"
					bind:value={workspaceCtx.settings.timezone}
					disabled={!isAdmin || saving}
				/>
			</SettingRow>
			<SettingRow for="week-start-select" label={m.settings_week_starts()}>
				<Select.Root
					type="single"
					disabled={!isAdmin || saving}
					value={String(workspaceCtx.settings.week_start)}
					onValueChange={(value) => (workspaceCtx.settings.week_start = Number(value))}
				>
					<Select.Trigger id="week-start-select" class="w-full">
						{workspaceCtx.settings.week_start === 0 ? m.settings_sunday() : m.settings_monday()}
					</Select.Trigger>
					<Select.Content>
						<Select.Item value="0">{m.settings_sunday()}</Select.Item>
						<Select.Item value="1">{m.settings_monday()}</Select.Item>
					</Select.Content>
				</Select.Root>
			</SettingRow>
		</SettingGroup>

		{#if isAdmin && (workspaceCtx.currentWorkspace?.client_reviews_enabled || workspaceCtx.savedSettings.require_client_review || workspaceCtx.savedSettings.approver_review_only)}
			<SettingGroup id="client-review" title={m.common_client_review()}>
				<SettingSwitch
					id="require-client-review"
					label={m.settings_require_client_review()}
					description={m.settings_require_client_review_description()}
					bind:checked={workspaceCtx.settings.require_client_review}
				/>
				{#if workspaceCtx.settings.require_client_review}
					<SettingSwitch
						id="allow-review-links"
						label={m.settings_allow_review_links()}
						description={m.settings_allow_review_links_description()}
						bind:checked={workspaceCtx.settings.allow_review_links}
					/>
				{/if}
				<SettingSwitch
					id="approver-review-only"
					label={m.settings_approver_review_only()}
					description={m.settings_approver_review_only_description()}
					bind:checked={workspaceCtx.settings.approver_review_only}
				/>
			</SettingGroup>
		{/if}
	</fieldset>

	{#if isAdmin}
		<SettingsSaveBar
			type="submit"
			dirty={workspaceCtx.settingsDirty}
			{saving}
			invalidReason={nameError}
			onDiscard={discardSettings}
		/>
	{/if}
</form>

<div class="mt-10 space-y-10">
	{#if isAdmin && workspaceCtx.currentWorkspace}
		{#key workspaceCtx.currentWorkspace.id}
			<CommentTriageSettings workspaceId={workspaceCtx.currentWorkspace.id} />
			<MediaGenerationSettings workspaceId={workspaceCtx.currentWorkspace.id} />
		{/key}
	{/if}
	<SettingGroup id="link-domains">
		<SettingRow labelId="link-domains-title" label={m.links_domains()} inline>
			<Button
				id="manage-domains"
				aria-labelledby="manage-domains link-domains-title"
				variant="outline"
				size="sm"
				href={resolveAppPath('/analytics/links?domains')}
			>
				{m.links_manage()}
			</Button>
		</SettingRow>
	</SettingGroup>
</div>

{#if isAdmin}
	<section
		id="workspace-danger"
		class="mt-10 scroll-mt-24 border-t pt-6 sm:pt-8"
		aria-labelledby="workspace-danger-heading"
	>
		<div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
			<div class="min-w-0">
				<h2 id="workspace-danger-heading" class="text-base font-semibold">
					{m.workspace_delete_confirm()}
				</h2>
				<p class="mt-1 max-w-2xl text-sm text-muted-foreground">
					{m.workspace_delete_description()}
				</p>
				{#if deletionBlockers.length > 0}
					<ul id="workspace-delete-blockers" class="mt-2 space-y-1 text-sm font-medium">
						{#each deletionBlockers as blocker (blocker)}
							<li>{blocker}</li>
						{/each}
					</ul>
				{/if}
			</div>
			<Button
				variant="destructive"
				class="shrink-0"
				disabled={deletionBlockers.length > 0}
				aria-describedby={deletionBlockers.length > 0 ? 'workspace-delete-blockers' : undefined}
				onclick={onDelete}
			>
				{m.workspace_delete_confirm()}
			</Button>
		</div>
	</section>
{/if}
