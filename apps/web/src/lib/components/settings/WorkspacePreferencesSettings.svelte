<script lang="ts">
	import * as Avatar from '@openpost/ui/components/avatar';
	import * as Select from '@openpost/ui/components/select';
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Label } from '@openpost/ui/components/label';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import FormField from '#lib/components/form-field.svelte';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import MediaPicker from '#lib/components/media-picker.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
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
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import CommentTriageSettings from './CommentTriageSettings.svelte';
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
				workspaceCtx.settings.approver_review_only !==
				workspaceCtx.savedSettings.approver_review_only
			) {
				settings.approver_review_only = workspaceCtx.settings.approver_review_only;
			}
			await workspaceCtx.saveSettings(settings);
			nameTouched = false;
			showToast(m.settings_saved());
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
	class="space-y-10"
	novalidate
	onsubmit={(event) => {
		event.preventDefault();
		void saveSettings();
	}}
>
	{#if !isAdmin}
		<InlineNotice tone="info" message={m.settings_workspace_admin_only()} />
	{/if}
	<!-- A disabled fieldset makes every control read-only for non-admins. -->
	<fieldset disabled={!isAdmin} class="m-0 min-w-0 space-y-8 border-0 p-0">
		<section id="workspace" class="scroll-mt-24 space-y-5">
			<div class="flex items-center gap-3 sm:gap-4">
				<Avatar.Root class="size-16">
					{#if workspaceCtx.settings.avatar_url}
						<Avatar.Image
							src={getAuthenticatedMediaURL(workspaceCtx.settings.avatar_url)}
							alt={workspaceCtx.currentWorkspace?.name || m.settings_workspace()}
						/>
					{/if}
					<Avatar.Fallback class="text-lg font-semibold">
						{workspaceInitials(workspaceCtx.settings.name)}
					</Avatar.Fallback>
				</Avatar.Root>
				<div class="min-w-0 flex-1 space-y-2">
					<p class="text-xs font-medium">{m.settings_workspace_image_url()}</p>
					<div class="flex flex-wrap gap-2">
						<Button
							type="button"
							variant="outline"
							multiline
							class="min-h-9 max-w-full py-1.5"
							onclick={() => (imagePickerOpen = true)}
						>
							<ThemeIcon role="image" class="size-4" />
							{m.settings_change_workspace_image()}
						</Button>
						{#if workspaceCtx.settings.avatar_url}
							<Button
								type="button"
								variant="ghost"
								class="px-2 text-destructive hover:text-destructive"
								onclick={() => (workspaceCtx.settings.avatar_url = '')}
							>
								<ThemeIcon role="delete" class="size-4" />
								<span class="sr-only sm:not-sr-only">{m.common_remove()}</span>
							</Button>
						{/if}
					</div>
				</div>
			</div>
			<div class="grid gap-4 sm:grid-cols-2">
				<FormField
					id="workspace-name-input"
					label={m.common_workspace_name()}
					required
					error={nameError}
					touched={nameTouched}
				>
					{#snippet children({ id, describedBy, invalid })}
						<Input
							{id}
							aria-describedby={describedBy}
							aria-invalid={invalid}
							bind:value={workspaceCtx.settings.name}
							oninput={() => (nameTouched = true)}
							onblur={() => (nameTouched = true)}
						/>
					{/snippet}
				</FormField>
				<div class="space-y-2">
					<Label for="workspace-color">{m.settings_workspace_color()}</Label>
					<ColorPicker
						id="workspace-color"
						label={m.settings_workspace_color()}
						value={workspaceCtx.settings.color}
						disabled={!isAdmin}
						{brandColors}
						onChange={(color) => (workspaceCtx.settings.color = color)}
					/>
				</div>
			</div>
		</section>

		<section id="date-time" class="scroll-mt-24 space-y-4">
			<SectionHeader title={m.common_date_and_time()} />
			<div class="grid gap-4 sm:grid-cols-2">
				<div class="space-y-2">
					<Label for="timezone-select">{m.common_timezone()}</Label>
					<TimezoneSelect
						id="timezone-select"
						triggerClass="min-h-fit w-full text-start whitespace-normal"
						bind:value={workspaceCtx.settings.timezone}
						disabled={!isAdmin}
					/>
				</div>
				<div class="space-y-2">
					<Label for="week-start-select">{m.settings_week_starts()}</Label>
					<Select.Root
						type="single"
						disabled={!isAdmin}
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
				</div>
			</div>
		</section>

		{#if isAdmin && (workspaceCtx.currentWorkspace?.client_reviews_enabled || workspaceCtx.savedSettings.require_client_review || workspaceCtx.savedSettings.approver_review_only)}
			<section id="client-review" class="scroll-mt-24 space-y-4">
				<SectionHeader title={m.common_client_review()} />
				{#snippet reviewOption(
					field: 'require_client_review' | 'approver_review_only',
					id: string,
					title: string,
					description: string
				)}
					<div class="flex max-w-2xl items-start gap-3">
						<Checkbox
							{id}
							class="mt-0.5"
							bind:checked={workspaceCtx.settings[field]}
							aria-labelledby={`${id}-label`}
							aria-describedby={`${id}-description`}
						/>
						<Label for={id} class="block min-w-0 flex-1 cursor-pointer text-sm leading-5">
							<span id={`${id}-label`}>{title}</span>
							<span id={`${id}-description`} class="mt-1 block font-normal text-muted-foreground">
								{description}
							</span>
						</Label>
					</div>
				{/snippet}
				{@render reviewOption(
					'require_client_review',
					'require-client-review',
					m.settings_require_client_review(),
					m.settings_require_client_review_description()
				)}
				{@render reviewOption(
					'approver_review_only',
					'approver-review-only',
					m.settings_approver_review_only(),
					m.settings_approver_review_only_description()
				)}
			</section>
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

<section
	id="link-domains"
	class="mt-8 flex scroll-mt-24 flex-wrap items-center justify-between gap-3"
>
	<div id="link-domains-title"><SectionHeader title={m.links_domains()} /></div>
	<Button
		id="manage-domains"
		aria-labelledby="manage-domains link-domains-title"
		variant="outline"
		size="sm"
		href={resolveAppPath('/analytics/links?domains')}
	>
		{m.links_manage()}
	</Button>
</section>

{#if isAdmin}
	{#if workspaceCtx.currentWorkspace}
		{#key workspaceCtx.currentWorkspace.id}
			<CommentTriageSettings workspaceId={workspaceCtx.currentWorkspace.id} />
		{/key}
	{/if}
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
