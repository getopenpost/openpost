<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { onDestroy } from 'svelte';
	import { get } from 'svelte/store';
	import { auth, type AuthIdentityToken } from '#lib/stores/auth.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { client } from '#lib/api/client.ts';
	import { showToast } from '#lib/toast.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import * as Avatar from '#lib/components/ui/avatar/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import SettingsSaveBar from '#lib/components/settings-save-bar.svelte';
	import ProfileAvatarUploader from '#lib/components/profile-avatar-uploader.svelte';
	import { runScopedMutation, throwIfProblem } from '#lib/query/run-mutation.ts';
	import { buildProfileUpdateBody, usernameProblem } from '../../../routes/settings/settings-data';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		adminQueryKeys,
		authConfigurationQueryOptions,
		publicProfileQueryKeys
	} from '@openpost/query-catalog';
	import { authQueryAPI } from '#lib/query/auth.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

	const publicProfileFieldIDs = [
		'display_name',
		'avatar',
		'joined_at',
		'activity',
		'platforms',
		'workspaces',
		'plan'
	] as const;

	const authState = $derived($auth);
	const unsavedChanges = getOptionalUnsavedChanges();
	let profileDisplayName = $state('');
	let profileUsername = $state('');
	let profilePublic = $state(false);
	let profileVisibleFields = $state.raw<string[]>([]);
	let savedProfileDisplayName = $state('');
	let savedProfileUsername = $state('');
	let savedProfilePublic = $state(false);
	let savedProfileVisibleFields = $state.raw<string[]>([]);
	let profileBusy = $state(false);
	let profileError = $state('');
	let usernameTouched = $state(false);
	let avatarUploaderOpen = $state(false);
	let lastProfileUserID = $state('');
	let avatarUploaderUserID = '';
	let avatarUploaderIdentity: AuthIdentityToken | undefined;
	let avatarUploaderOpenedGeneration = 0;
	let avatarUploaderGeneration = 0;
	let profileMutationGeneration = 0;
	let mounted = true;
	const authConfigurationQuery = createQuery(() => authConfigurationQueryOptions(authQueryAPI));
	const publicProfilesAvailable = $derived(
		authConfigurationQuery.data?.public_profiles_enabled ?? null
	);
	const publicProfilesError = $derived(
		authConfigurationQuery.error
			? toUserMessage(authConfigurationQuery.error, m.settings_public_profiles_load_failed())
			: ''
	);

	const profileEmail = $derived(authState.user?.email ?? '');
	const profileAvatarURL = $derived(authState.user?.avatar_url ?? '');
	const profileDirty = $derived(
		profileDisplayName !== savedProfileDisplayName ||
			profileUsername !== savedProfileUsername ||
			(publicProfilesAvailable === true &&
				(profilePublic !== savedProfilePublic ||
					sortedValues(profileVisibleFields) !== sortedValues(savedProfileVisibleFields)))
	);
	const usernameError = $derived.by(() => {
		switch (usernameProblem(profileUsername)) {
			case 'length':
				return m.settings_username_length();
			case 'pattern':
				return m.settings_username_pattern();
			case 'reserved':
				return m.settings_username_reserved();
			default:
				return '';
		}
	});
	const selectedPublicProfileFields = $derived(
		publicProfileFieldIDs.filter((field) => profileVisibleFields.includes(field))
	);
	const profileInitials = $derived(initials(profileDisplayName || profileEmail || 'OP'));
	const publicProfilePreviewInitials = $derived(
		initials(
			(profileVisibleFields.includes('display_name') ? profileDisplayName : '') ||
				(usernameError ? savedProfileUsername : profileUsername) ||
				'OP'
		)
	);

	function initials(value: string) {
		const parts = value
			.replace(/@.*/, '')
			.split(/[\s._-]+/)
			.filter(Boolean);
		return (parts[0]?.[0] ?? 'O').toUpperCase() + (parts[1]?.[0] ?? '').toUpperCase();
	}

	function sortedValues(values: readonly string[] | undefined) {
		return [...(values ?? [])].sort().join('\u0000');
	}

	function notify(message: string, tone: 'success' | 'error' = 'success') {
		showToast(message, tone);
	}

	function publicProfileFieldLabel(field: string) {
		if (field === 'display_name') return m.settings_public_field_display_name();
		if (field === 'avatar') return m.settings_public_field_avatar();
		if (field === 'joined_at') return m.settings_public_field_joined_at();
		if (field === 'activity') return m.settings_public_field_activity();
		if (field === 'platforms') return m.settings_public_field_platforms();
		if (field === 'workspaces') return m.settings_public_field_workspaces();
		if (field === 'plan') return m.settings_public_field_plan();
		return field;
	}

	function togglePublicProfileField(field: string, checked: boolean) {
		profileVisibleFields = checked
			? [...new Set([...profileVisibleFields, field])]
			: profileVisibleFields.filter((value) => value !== field);
	}

	function evictPublicProfiles(...usernames: Array<string | null | undefined>) {
		const normalizedUsernames = usernames.flatMap((value) => {
			const username = value?.trim();
			return username ? [username] : [];
		});
		for (const username of new Set(normalizedUsernames)) {
			queryClient.removeQueries({
				queryKey: publicProfileQueryKeys.detail(username),
				exact: true
			});
		}
	}

	function profileMutationIsCurrent(identity: AuthIdentityToken, generation: number) {
		return (
			generation === profileMutationGeneration &&
			auth.isIdentityCurrent(identity) &&
			authState.user?.id === identity.userID &&
			lastProfileUserID === identity.userID
		);
	}

	function openAvatarUploader() {
		const identity = auth.captureIdentity();
		if (!identity) return;
		avatarUploaderUserID = identity.userID;
		avatarUploaderIdentity = identity;
		avatarUploaderOpenedGeneration = ++avatarUploaderGeneration;
		avatarUploaderOpen = true;
	}

	function avatarActorIsCurrent() {
		return (
			auth.isIdentityCurrent(avatarUploaderIdentity) &&
			get(auth).user?.id === avatarUploaderUserID &&
			lastProfileUserID === avatarUploaderUserID
		);
	}

	function avatarUploadIsCurrent() {
		return (
			mounted &&
			avatarUploaderOpenedGeneration === avatarUploaderGeneration &&
			avatarActorIsCurrent()
		);
	}

	async function saveProfile(event: SubmitEvent) {
		event.preventDefault();
		usernameTouched = true;
		// Enter-key submissions bypass the save button, so gate here too.
		if (profileBusy || usernameError) return;
		const identity = auth.captureIdentity();
		if (!identity || identity.userID !== lastProfileUserID) return;
		const generation = profileMutationGeneration;
		const previousUsername = authState.user?.username;
		const body = buildProfileUpdateBody({
			displayName: profileDisplayName,
			username: profileUsername,
			publicProfilesAvailable,
			publicProfileEnabled: profilePublic,
			publicProfileVisibleFields: [...profileVisibleFields]
		});
		await runScopedMutation({
			context: m.settings_profile_save_failed(),
			isCurrent: () => profileMutationIsCurrent(identity, generation),
			setBusy: (busy) => (profileBusy = busy),
			setError: (message) => (profileError = message),
			run: async () => {
				const result = await client.PATCH('/auth/profile', { body });
				throwIfProblem(result, m.settings_profile_save_failed());
				const data = result.data;
				if (!data) throw new Error(m.settings_profile_save_failed());
				const currentUser = get(auth).user;
				if (!auth.isIdentityCurrent(identity) || currentUser?.id !== identity.userID) return data;
				auth.setUser({
					...currentUser,
					display_name: data.display_name,
					username: data.username,
					public_profile_enabled: data.public_profile_enabled,
					public_profile_visible_fields: data.public_profile_visible_fields
				});
				evictPublicProfiles(previousUsername, data.username);
				await Promise.all([
					queryClient.invalidateQueries({ queryKey: adminQueryKeys.usersRoot() }),
					queryClient.invalidateQueries({ queryKey: adminQueryKeys.aiPrompts(), exact: true })
				]);
				return data;
			},
			onSuccess: (data) => {
				profileDisplayName = data.display_name ?? '';
				profileUsername = data.username ?? '';
				profilePublic = Boolean(data.public_profile_enabled);
				profileVisibleFields = [...(data.public_profile_visible_fields ?? publicProfileFieldIDs)];
				savedProfileDisplayName = profileDisplayName;
				savedProfileUsername = profileUsername;
				savedProfilePublic = profilePublic;
				savedProfileVisibleFields = [...profileVisibleFields];
				usernameTouched = false;
				notify(m.settings_profile_updated());
			}
		});
	}

	function discardProfile() {
		profileDisplayName = savedProfileDisplayName;
		profileUsername = savedProfileUsername;
		profilePublic = savedProfilePublic;
		profileVisibleFields = [...savedProfileVisibleFields];
		usernameTouched = false;
		profileError = '';
	}

	function handleAvatarUploaded(avatarURL: string) {
		if (!avatarActorIsCurrent()) return;
		const user = get(auth).user;
		if (!user) return;
		evictPublicProfiles(user.username);
		auth.setUser({ ...user, avatar_url: avatarURL });
		void queryClient.invalidateQueries({
			queryKey: adminQueryKeys.usersRoot()
		});
		if (!avatarUploadIsCurrent()) return;
		notify(m.settings_picture_updated());
	}

	async function reconcileUncertainAvatarUpload() {
		const actorID = avatarUploaderUserID;
		const identity = avatarUploaderIdentity;
		if (!identity || !avatarActorIsCurrent()) return;
		const user = get(auth).user;
		if (!actorID || user?.id !== actorID) return;
		evictPublicProfiles(user.username);
		void queryClient.invalidateQueries({
			queryKey: adminQueryKeys.usersRoot()
		});
		const projection = auth.captureUserProjection(actorID);
		if (!projection) return;
		try {
			const bootstrap = await workspaceCtx.loadWorkspaces(workspaceCtx.currentWorkspace?.id, {
				selectionIsCurrent: () => auth.isIdentityCurrent(identity)
			});
			if (auth.isIdentityCurrent(identity)) auth.projectBootstrap(bootstrap, projection);
		} catch {
			// The invalidated bootstrap retries when the next owner mounts.
		}
	}

	async function removeAvatar() {
		if (!profileAvatarURL) return;
		const identity = auth.captureIdentity();
		const user = authState.user;
		if (!identity || !user || identity.userID !== user.id || user.id !== lastProfileUserID) return;
		const generation = profileMutationGeneration;
		await runScopedMutation({
			context: m.settings_picture_remove_failed(),
			isCurrent: () => profileMutationIsCurrent(identity, generation),
			setBusy: (busy) => (profileBusy = busy),
			setError: (message) => (profileError = message),
			run: async () => {
				throwIfProblem(
					await client.DELETE('/auth/profile/avatar', {}),
					m.settings_picture_remove_failed()
				);
				const currentUser = get(auth).user;
				if (!auth.isIdentityCurrent(identity) || currentUser?.id !== identity.userID) return;
				evictPublicProfiles(currentUser.username);
				auth.setUser({ ...currentUser, avatar_url: '' });
				await queryClient.invalidateQueries({ queryKey: adminQueryKeys.usersRoot() });
			},
			onSuccess: () => notify(m.settings_picture_removed())
		});
	}

	$effect(() => {
		const user = authState.user;
		const userID = user?.id ?? '';
		const actorChanged = userID !== lastProfileUserID;
		const preserveDraft = !actorChanged && profileDirty;
		if (actorChanged) {
			profileMutationGeneration += 1;
			lastProfileUserID = userID;
			avatarUploaderUserID = '';
			avatarUploaderIdentity = undefined;
			avatarUploaderOpen = false;
			profileBusy = false;
			profileError = '';
		}
		if (user && userID) {
			const displayName = user.display_name || '';
			const username = user.username || '';
			const publicProfile = Boolean(user.public_profile_enabled);
			const visibleFields = [...(user.public_profile_visible_fields ?? publicProfileFieldIDs)];
			savedProfileDisplayName = displayName;
			savedProfileUsername = username;
			savedProfilePublic = publicProfile;
			savedProfileVisibleFields = visibleFields;
			if (!preserveDraft) {
				profileDisplayName = displayName;
				profileUsername = username;
				profilePublic = publicProfile;
				profileVisibleFields = [...visibleFields];
			}
		} else {
			savedProfileDisplayName = '';
			savedProfileUsername = '';
			savedProfilePublic = false;
			savedProfileVisibleFields = [];
			profileDisplayName = '';
			profileUsername = '';
			profilePublic = false;
			profileVisibleFields = [];
		}
	});

	onDestroy(() => {
		mounted = false;
		avatarUploaderGeneration += 1;
		profileMutationGeneration += 1;
	});

	$effect(() => {
		unsavedChanges?.set('profile-settings', profileDirty, m.settings_unsaved_changes(), {
			onDiscard: discardProfile
		});
		return () => unsavedChanges?.clear('profile-settings');
	});
</script>

{#if avatarUploaderOpen}
	<ProfileAvatarUploader
		bind:open={avatarUploaderOpen}
		onComplete={handleAvatarUploaded}
		onUncertain={() => void reconcileUncertainAvatarUpload()}
		onError={(message) => {
			if (avatarUploadIsCurrent()) profileError = message;
		}}
	/>
{/if}

<form onsubmit={saveProfile} novalidate class="space-y-10">
	<section class="flex flex-col gap-6 sm:flex-row sm:items-start">
		<div class="group relative size-24 shrink-0">
			<Avatar.Root class="size-24 border bg-muted">
				{#if profileAvatarURL}
					<Avatar.Image
						src={profileAvatarURL}
						alt={m.settings_profile_avatar_alt()}
						class="object-cover"
					/>
				{/if}
				<Avatar.Fallback class="bg-muted text-xl font-semibold text-muted-foreground">
					{profileInitials}
				</Avatar.Fallback>
			</Avatar.Root>
			<Tip label={m.settings_change_profile_picture()}>
				{#snippet trigger(tipProps)}
					<button
						{...tipProps}
						type="button"
						data-cuelume-toggle="tap"
						onclick={openAvatarUploader}
						class="absolute inset-0 flex items-center justify-center rounded-full bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:inset-auto [@media(pointer:coarse)]:end-0 [@media(pointer:coarse)]:bottom-0 [@media(pointer:coarse)]:size-11 [@media(pointer:coarse)]:border-2 [@media(pointer:coarse)]:border-background [@media(pointer:coarse)]:opacity-100"
						aria-label={m.settings_change_profile_picture()}
					>
						<ThemeIcon role="camera" class="size-6" />
					</button>
				{/snippet}
			</Tip>
		</div>
		<div class="min-w-0 flex-1 space-y-5">
			<div class="flex flex-wrap gap-2">
				<Button type="button" variant="outline" onclick={openAvatarUploader}
					><ThemeIcon role="camera" class="size-4" />{m.settings_change_picture()}</Button
				>
				{#if profileAvatarURL}<Button
						type="button"
						variant="ghost"
						class="text-destructive hover:text-destructive"
						onclick={removeAvatar}
						disabled={profileBusy}
						><ThemeIcon role="delete" class="size-4" />{m.settings_remove()}</Button
					>{/if}
			</div>
			<div class="grid gap-x-4 gap-y-5 sm:grid-cols-2">
				<FormField id="profile-display-name" label={m.settings_display_name()}>
					{#snippet children({ id, describedBy, invalid })}
						<Input
							{id}
							aria-describedby={describedBy}
							aria-invalid={invalid}
							bind:value={profileDisplayName}
							placeholder={m.settings_your_name()}
							maxlength={120}
						/>
					{/snippet}
				</FormField>
				<FormField
					id="profile-username"
					label={m.settings_username()}
					description={m.settings_username_help()}
					error={usernameError}
					touched={usernameTouched}
					required
				>
					{#snippet children({ id, describedBy, invalid })}
						<div class="relative">
							<span
								class="pointer-events-none absolute inset-y-0 start-3 flex items-center text-sm text-muted-foreground"
								aria-hidden="true">@</span
							>
							<Input
								{id}
								aria-describedby={describedBy}
								aria-invalid={invalid}
								bind:value={profileUsername}
								oninput={() => (usernameTouched = true)}
								class="ps-7"
								maxlength={30}
								autocomplete="username"
							/>
						</div>
					{/snippet}
				</FormField>
			</div>
			<div class="space-y-1">
				<p class="text-sm font-medium">{m.common_email()}</p>
				<p class="text-sm break-all">{profileEmail}</p>
			</div>
		</div>
	</section>

	{#if publicProfilesError}
		<InlineNotice
			tone={publicProfilesAvailable === null ? 'error' : 'warning'}
			message={publicProfilesError}
		>
			{#snippet actions()}
				<Button
					type="button"
					variant="outline"
					size="sm"
					onclick={() => void authConfigurationQuery.refetch()}
				>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/if}

	{#if publicProfilesAvailable === false}
		<p class="text-sm text-muted-foreground">{m.settings_public_profile_unavailable()}</p>
	{:else if publicProfilesAvailable === true}
		<section class="space-y-5">
			<SectionHeader title={m.settings_public_profile_heading()} />
			<div class="flex items-start gap-3">
				<Checkbox
					id="profile-public"
					bind:checked={profilePublic}
					aria-describedby="profile-public-description"
				/>
				<div class="min-w-0 flex-1">
					<Label for="profile-public" class="font-medium">{m.settings_public_profile()}</Label>
					{#if authState.user?.public_profile_enabled && authState.user.username}
						<a
							href={resolveAppPath(`/u/${authState.user.username}`)}
							target="_blank"
							rel="noreferrer"
							class="mt-1 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary hover:underline"
							>{m.settings_view_public_profile()}<ThemeIcon
								role="external-link"
								class="size-4"
								aria-hidden="true"
							/></a
						>
					{/if}
				</div>
			</div>
			<fieldset class="space-y-3">
				<legend class="text-sm font-medium">{m.settings_public_profile_fields()}</legend>
				<p class="text-sm text-muted-foreground">
					{m.settings_public_profile_fields_description()}
				</p>
				<div class="grid gap-x-4 sm:grid-cols-2">
					{#each publicProfileFieldIDs as field (field)}
						<div class="flex min-h-11 items-center gap-3">
							<Checkbox
								id={`public-profile-field-${field}`}
								checked={profileVisibleFields.includes(field)}
								onCheckedChange={(checked) => togglePublicProfileField(field, checked)}
							/><Label for={`public-profile-field-${field}`} class="font-normal"
								>{publicProfileFieldLabel(field)}</Label
							>
						</div>
					{/each}
				</div>
				{#if profileVisibleFields.includes('workspaces')}<InlineNotice
						tone="warning"
						message={m.settings_public_profile_workspace_warning()}
					/>{/if}
			</fieldset>
			<div class="max-w-md rounded-lg border p-4" data-testid="public-profile-preview">
				<p class="mb-3 text-sm font-medium">
					{m.settings_public_profile_preview()}
				</p>
				<div class="flex items-center gap-3">
					{#if profileAvatarURL && profileVisibleFields.includes('avatar')}<img
							src={profileAvatarURL}
							alt=""
							class="size-12 rounded-full border bg-muted object-cover"
						/>{:else}<div
							class="flex size-12 items-center justify-center rounded-full border bg-muted font-semibold"
						>
							{publicProfilePreviewInitials}
						</div>{/if}
					<div class="min-w-0">
						{#if profileVisibleFields.includes('display_name') && profileDisplayName}<p
								class="truncate font-medium"
							>
								{profileDisplayName}
							</p>{/if}
						<p class="truncate text-sm text-muted-foreground">
							@{usernameError ? savedProfileUsername : profileUsername}
						</p>
					</div>
				</div>
				{#if !profilePublic}<p class="mt-3 text-sm text-muted-foreground">
						{m.settings_public_profile_preview_private()}
					</p>{:else if selectedPublicProfileFields.length}<div class="mt-3 flex flex-wrap gap-2">
						{#each selectedPublicProfileFields as field (field)}<span
								class="rounded-full border px-2 py-1 text-xs text-muted-foreground"
								>{publicProfileFieldLabel(field)}</span
							>{/each}
					</div>{/if}
			</div>
		</section>
	{:else if !publicProfilesError}
		<p class="text-sm text-muted-foreground" aria-live="polite">
			{m.common_loading()}
		</p>
	{/if}

	{#if profileError}<InlineNotice tone="error" message={profileError} />{/if}
	<SettingsSaveBar
		type="submit"
		dirty={profileDirty}
		saving={profileBusy}
		invalidReason={usernameError}
		label={m.settings_save_profile()}
		onDiscard={discardProfile}
	/>
</form>
