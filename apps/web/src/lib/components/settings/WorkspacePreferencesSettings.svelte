<script lang="ts">
	import * as Avatar from '$lib/components/ui/avatar';
	import * as Select from '$lib/components/ui/select';
	import { Button } from '$lib/components/ui/button';
	import { Label } from '$lib/components/ui/label';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Input } from '$lib/components/ui/input';
	import FormField from '$lib/components/form-field.svelte';
	import ColorPicker from '$lib/components/color-picker.svelte';
	import MediaPicker from '$lib/components/media-picker.svelte';
	import SectionHeader from '$lib/components/section-header.svelte';
	import SettingsSaveBar from '$lib/components/settings-save-bar.svelte';
	import { client } from '$lib/api/client';
	import { toUserMessage } from '$lib/errors';
	import { getAuthenticatedMediaURL } from '$lib/media-url';
	import { queryImageEditorBrandKit } from '$lib/query/image-editor';
	import type { ImageEditorBrandKit } from '$lib/image-editor/types';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import { getOptionalUnsavedChanges } from '$lib/unsaved-changes.svelte';
	import { showToast } from '$lib/toast';
	import { m } from '$lib/paraglide/messages';
	import { ThemeIcon } from '$lib/themes/icons';
	import { getLocaleTag } from '$lib/i18n';
	import {
		getTimezoneLabel,
		timezoneOptions,
		type TimezoneOption
	} from '../../../routes/settings/settings-data';

	let {
		onDelete
	}: {
		onDelete: () => void;
	} = $props();
	let imagePickerOpen = $state(false);
	let brandColors = $state.raw<ImageEditorBrandKit['colors']>([]);
	let deletionBlockers = $state.raw<string[]>([]);
	let loadedWorkspaceID = '';
	let requestSequence = 0;
	let saving = $state(false);
	let nameTouched = $state(false);
	const unsavedChanges = getOptionalUnsavedChanges();
	const isAdmin = $derived(workspaceCtx.currentWorkspace?.role === 'admin');

	const nameError = $derived(
		workspaceCtx.settings.name.trim() ? '' : m.settings_workspace_name_required()
	);

	const groupedTimezones = $derived.by(() => {
		const groups: Record<string, TimezoneOption[]> = {};
		for (const timezone of timezoneOptions(workspaceCtx.settings.timezone, getLocaleTag())) {
			if (!groups[timezone.group]) groups[timezone.group] = [];
			groups[timezone.group].push(timezone);
		}
		return groups;
	});

	async function loadWorkspaceDetails(workspaceID: string, admin: boolean) {
		const sequence = ++requestSequence;
		loadedWorkspaceID = workspaceID;
		deletionBlockers = [];
		const [kit, preview] = await Promise.all([
			queryImageEditorBrandKit(workspaceID).catch(() => null),
			admin
				? client
						.GET('/workspaces/{id}/deletion-preview', { params: { path: { id: workspaceID } } })
						.catch(() => null)
				: null
		]);
		if (sequence !== requestSequence) return;
		brandColors = kit?.colors ?? [];
		deletionBlockers = (preview?.data?.blockers ?? []).map((blocker) =>
			blocker.code === 'final_workspace'
				? m.workspace_delete_blocker_final_workspace()
				: blocker.code === 'active_billing'
					? m.workspace_delete_blocker_active_billing()
					: blocker.code === 'pending_external_writes'
						? m.workspace_delete_blocker_pending_external_writes()
						: m.workspace_delete_blocker_pending_cleanup()
		);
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
		if (workspaceID && workspaceID !== loadedWorkspaceID)
			void loadWorkspaceDetails(workspaceID, isAdmin);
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
						<ThemeIcon role="delete" class="size-4" />{m.settings_remove()}
					</Button>
				{/if}
			</div>
		</div>
		<div class="grid gap-x-4 gap-y-5 sm:grid-cols-2">
			<FormField
				id="workspace-name-input"
				label={m.onboarding_workspace_name()}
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
		<SectionHeader title={m.settings_date_time()} />
		<div class="grid gap-x-4 gap-y-5 sm:grid-cols-2">
			<div class="space-y-2">
				<Label for="timezone-select">{m.settings_timezone()}</Label>
				<Select.Root
					type="single"
					value={workspaceCtx.settings.timezone}
					onValueChange={(value) => (workspaceCtx.settings.timezone = value)}
				>
					<Select.Trigger id="timezone-select" class="w-full">
						{getTimezoneLabel(workspaceCtx.settings.timezone, getLocaleTag())}
					</Select.Trigger>
					<Select.Content class="max-h-80 overflow-y-auto">
						{#each Object.entries(groupedTimezones) as [group, values] (group)}
							<Select.Group>
								<Select.GroupHeading class="text-xs">{group}</Select.GroupHeading>
								{#each values as timezone (timezone.value)}
									<Select.Item value={timezone.value}>{timezone.label}</Select.Item>
								{/each}
							</Select.Group>
						{/each}
					</Select.Content>
				</Select.Root>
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

	{#if isAdmin && (workspaceCtx.currentWorkspace?.client_reviews_enabled || workspaceCtx.savedSettings.require_client_review)}
		<section id="client-review" class="scroll-mt-24 space-y-4">
			<SectionHeader title={m.settings_client_review()} />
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
		</section>
	{/if}

	<SettingsSaveBar
		type="submit"
		dirty={workspaceCtx.settingsDirty}
		{saving}
		invalidReason={nameError}
		onDiscard={discardSettings}
	/>
</form>

{#if isAdmin}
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
