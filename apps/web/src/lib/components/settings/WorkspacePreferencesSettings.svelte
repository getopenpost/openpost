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

	const nameError = $derived(
		workspaceCtx.settings.name.trim() ? '' : m.settings_workspace_name_required()
	);

	async function loadBrandColors(workspaceID: string) {
		const sequence = ++requestSequence;
		loadedWorkspaceID = workspaceID;
		const kit = await queryImageEditorBrandKit(workspaceID).catch(() => null);
		if (sequence !== requestSequence) return;
		brandColors = kit?.colors ?? [];
	}

	async function saveSettings() {
		nameTouched = true;
		if (nameError || saving) return;
		saving = true;
		try {
			const settings: Partial<typeof workspaceCtx.settings> = {
				name: workspaceCtx.settings.name.trim(),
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
	<fieldset disabled={!isAdmin} class="m-0 min-w-0 space-y-10 border-0 p-0">
		<section id="workspace" class="scroll-mt-24 space-y-6">
			<div class="flex flex-wrap items-center gap-4">
				<Avatar.Root class="size-16 rounded-lg">
					{#if workspaceCtx.settings.avatar_url}
						<Avatar.Image
							src={getAuthenticatedMediaURL(workspaceCtx.settings.avatar_url)}
							alt={workspaceCtx.currentWorkspace?.name || m.settings_workspace()}
							class="object-cover"
						/>
					{/if}
					<Avatar.Fallback class="rounded-lg bg-muted text-lg font-semibold text-muted-foreground">
						{(workspaceCtx.settings.name.trim()[0] ?? 'W').toUpperCase()}
					</Avatar.Fallback>
				</Avatar.Root>
				<div class="flex flex-col gap-2">
					<p class="text-sm font-medium">
						{m.settings_workspace_image_url()}
						<span class="font-normal text-muted-foreground">({m.common_optional()})</span>
					</p>
					<div class="flex flex-wrap gap-2">
						<Button type="button" variant="outline" onclick={() => (imagePickerOpen = true)}>
							<ThemeIcon role="image" class="size-4" />
							{m.settings_change_workspace_image()}
						</Button>
						{#if workspaceCtx.settings.avatar_url}
							<Button
								type="button"
								variant="ghost"
								class="text-destructive hover:text-destructive"
								onclick={() => (workspaceCtx.settings.avatar_url = '')}
							>
								<ThemeIcon role="delete" class="size-4" />{m.common_remove()}
							</Button>
						{/if}
					</div>
				</div>
			</div>
			<div class="grid gap-x-4 gap-y-5 sm:grid-cols-2">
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
							onblur={() => (nameTouched = true)}
							maxlength={100}
						/>
					{/snippet}
				</FormField>
				<div class="space-y-2">
					<Label for="workspace-color">{m.settings_workspace_color()}</Label>
					<div class="[&>button]:min-h-11 [&>button]:w-full">
						<ColorPicker
							id="workspace-color"
							label={m.settings_workspace_color()}
							value={workspaceCtx.settings.color}
							{brandColors}
							onChange={(color) => (workspaceCtx.settings.color = color)}
						/>
					</div>
				</div>
			</div>
		</section>

		<section id="date-time" class="scroll-mt-24 space-y-4">
			<SectionHeader title={m.common_date_and_time()} />
			<div class="grid gap-x-4 gap-y-5 sm:grid-cols-2">
				<div class="space-y-2">
					<Label for="timezone-select">{m.common_timezone()}</Label>
					<TimezoneSelect
						id="timezone-select"
						bind:value={workspaceCtx.settings.timezone}
						disabled={!isAdmin}
					/>
				</div>
				<div class="space-y-2">
					<Label for="week-start-select">{m.settings_week_starts()}</Label>
					<Select.Root
						type="single"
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

		<section id="link-domains" class="flex scroll-mt-24 items-center justify-between gap-3">
			<SectionHeader title={m.links_domains()} />
			<Button variant="outline" size="sm" href={resolveAppPath('/analytics/links?domains')}>
				{m.links_manage()}
			</Button>
		</section>

		{#if isAdmin && (workspaceCtx.currentWorkspace?.client_reviews_enabled || workspaceCtx.savedSettings.require_client_review || workspaceCtx.savedSettings.approver_review_only)}
			<section id="client-review" class="scroll-mt-24 space-y-4">
				<SectionHeader title={m.common_client_review()} />
				<div class="flex items-start gap-3">
					<Checkbox
						id="require-client-review"
						bind:checked={workspaceCtx.settings.require_client_review}
						aria-describedby="require-client-review-description"
					/>
					<div class="min-w-0 flex-1">
						<Label for="require-client-review" class="font-medium"
							>{m.settings_require_client_review()}</Label
						>
						<p id="require-client-review-description" class="mt-1 text-sm text-muted-foreground">
							{m.settings_require_client_review_description()}
						</p>
					</div>
				</div>
				<div class="flex items-start gap-3">
					<Checkbox
						id="approver-review-only"
						bind:checked={workspaceCtx.settings.approver_review_only}
						aria-describedby="approver-review-only-description"
					/>
					<div class="min-w-0 flex-1">
						<Label for="approver-review-only" class="font-medium"
							>{m.settings_approver_review_only()}</Label
						>
						<p id="approver-review-only-description" class="mt-1 text-sm text-muted-foreground">
							{m.settings_approver_review_only_description()}
						</p>
					</div>
				</div>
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

{#if isAdmin}
	{#if workspaceCtx.currentWorkspace}
		{#key workspaceCtx.currentWorkspace.id}
			<CommentTriageSettings workspaceId={workspaceCtx.currentWorkspace.id} />
		{/key}
	{/if}
	<section
		id="workspace-danger"
		class="mt-12 scroll-mt-24 space-y-3 border-t pt-8"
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
		{#if deletionBlockers.length > 0}
			<ul id="workspace-delete-blockers" class="space-y-1 text-sm text-muted-foreground">
				{#each deletionBlockers as blocker (blocker)}
					<li>{blocker}</li>
				{/each}
			</ul>
		{/if}
	</section>
{/if}
