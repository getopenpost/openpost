<script lang="ts">
	import { PlatformGlyph } from '@openpost/social-preview';
	import { onDestroy, tick } from 'svelte';
	import { client } from '#lib/api/client.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { zernioSettingsQueryOptions } from '@openpost/query-catalog';
	import { accountCatalogQueryAPI } from '#lib/query/accounts.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { Input } from '@openpost/ui/components/input';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import { getPlatformColor, getPlatformName } from '#lib/utils.ts';
	import AppSelect, { type AppSelectOption } from './app-select.svelte';
	import DestructiveConfirmDialog from './destructive-confirm-dialog.svelte';
	import FormField from './form-field.svelte';
	import InlineNotice from './inline-notice.svelte';
	import PlatformIcon from './platform-icon.svelte';
	import YouTubeBrand from './youtube-brand.svelte';
	import ZernioMark from './zernio-mark.svelte';

	let {
		workspaceID,
		serverKey,
		configured,
		isCurrent,
		onClose,
		onChange,
		onRefresh
	}: {
		workspaceID: string;
		serverKey: boolean;
		configured: boolean;
		isCurrent: () => boolean;
		onClose: () => void;
		onChange: (ids?: string[]) => Promise<void>;
		onRefresh: () => Promise<void>;
	} = $props();

	const controller = new AbortController();
	const settingsQuery = createQuery(
		() => ({
			...zernioSettingsQueryOptions(accountCatalogQueryAPI, workspaceID),
			enabled: isCurrent()
		}),
		() => queryClient
	);
	const settings = $derived(settingsQuery.data);
	let selected = $derived(
		settings?.platforms.filter((platform) => settings.enabled_platforms.includes(platform)) ?? []
	);
	let profiles = $state.raw<AppSelectOption[]>();
	let profileID = $state('');
	let key = $state('');
	let keyField = $state<HTMLInputElement | null>(null);
	let replacing = $state(false);
	let confirmRemoval = $state(false);
	let pending = $state<'profiles' | 'save' | null>(null);
	let error = $state('');
	let profileError = $state('');
	const fromServer = $derived(settings?.server_key ?? serverKey);
	const saved = $derived(settings?.configured ?? configured);
	const needsKey = $derived(!fromServer && (!saved || replacing));
	const existingProfileRequired = $derived(settings?.existing_profile_required ?? false);
	const profile = $derived(
		profiles?.length
			? profiles.find((option) => option.value === profileID)?.value
			: settings?.profile_id
	);
	const missingRequiredProfile = $derived(existingProfileRequired && !profile);

	onDestroy(() => controller.abort());

	function current() {
		return !controller.signal.aborted && isCurrent();
	}

	function resetProfiles() {
		profiles = undefined;
		profileID = '';
		error = '';
		profileError = '';
	}

	/** What to do next when it was not the key. Undefined leaves the action's own message. */
	function zernioFailure(response: Response, code: string | undefined): string | undefined {
		if (response.status === 429) return m.error_reason_rate_limited();
		switch (code) {
			case 'provider_unreachable':
			case 'provider_failing':
				return m.accounts_zernio_unreachable();
			case 'provider_access_refused':
				return m.accounts_zernio_refused();
			default:
				return undefined;
		}
	}

	async function replaceKey(replace: boolean) {
		replacing = replace;
		key = '';
		resetProfiles();
		await tick();
		keyField?.focus();
	}

	// Credentials stay in the form and go directly to the server. Never display
	// upstream errors here, since an intermediary can echo the request body.
	async function update(action: 'profiles' | 'save') {
		if (!settings || pending || !current()) return;
		if (action === 'save' && missingRequiredProfile) return;
		error = '';
		if (needsKey && !key.trim()) {
			keyField?.focus();
			error = m.common_this_field_is_required();
			return;
		}
		if (action === 'save' && profiles?.length && !profile) {
			profileError = m.accounts_zernio_choose_profile();
			document.getElementById('zernio-profile')?.focus();
			return;
		}
		const credentials = {
			workspace_id: workspaceID,
			...(needsKey && { api_key: key.trim() })
		};
		pending = action;
		try {
			if (action === 'profiles') {
				const {
					data,
					error: problem,
					response
				} = await client.POST('/accounts/zernio/profiles', {
					body: credentials,
					cache: 'no-store',
					signal: controller.signal
				});
				if (!current()) return;
				if (!data || (existingProfileRequired && !data.profiles.length)) {
					error = zernioFailure(response, problem?.code) ?? m.accounts_zernio_profiles_failed();
					return;
				}
				const byName = Map.groupBy(data.profiles, (profile) => profile.name);
				profiles = data.profiles.map(({ id, name }) => ({
					value: id,
					label: byName.get(name)?.length === 1 ? name : `${name} · ${id}`
				}));
				profileID = profiles.find((option) => option.value === settings?.profile_id)?.value ?? '';
				return;
			}
			const { error: problem, response } = await client.PUT('/accounts/zernio', {
				body: { ...credentials, ...(profile && { profile_id: profile }), platforms: selected },
				cache: 'no-store'
			});
			if (!current()) return;
			if (!response.ok) {
				error =
					response.status === 409
						? m.accounts_zernio_conflict()
						: (zernioFailure(response, problem?.code) ?? m.accounts_zernio_save_failed());
				if (!needsKey && response.status === 400) await onRefresh();
				return;
			}
			key = '';
			await onChange([]);
			showToast(m.settings_saved(), 'success');
		} catch {
			error =
				action === 'profiles'
					? m.accounts_zernio_profiles_failed()
					: m.accounts_zernio_save_failed();
		} finally {
			pending = null;
			if (action === 'profiles' && profiles?.length) {
				await tick();
				if (current()) document.getElementById('zernio-profile')?.focus();
			}
		}
	}

	async function removeKey() {
		if (!current() || fromServer || !saved) return { ok: false };
		try {
			const { response } = await client.DELETE('/accounts/zernio', {
				params: { query: { workspace_id: workspaceID } }
			});
			if (!response.ok || !current())
				return { ok: false, message: m.accounts_zernio_remove_failed() };
			await onChange([]);
			return { ok: true, successMessage: m.accounts_zernio_removed() };
		} catch {
			return { ok: false, message: m.accounts_zernio_remove_failed() };
		}
	}
</script>

<Dialog.Root
	open
	onOpenChange={(open) => {
		if (!open) onClose();
	}}
>
	<Dialog.Content
		class="sm:max-w-xl"
		mobileLayout="sheet"
		aria-busy={settingsQuery.isPending || !!pending}
		showCloseButton={pending !== 'save'}
		escapeKeydownBehavior={pending === 'save' ? 'ignore' : 'close'}
		interactOutsideBehavior={pending === 'save' ? 'ignore' : 'close'}
	>
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2">
				<ZernioMark />
				{m.accounts_zernio_available()}
			</Dialog.Title>
			<Dialog.Description>{m.accounts_zernio_description()}</Dialog.Description>
		</Dialog.Header>
		{#if settings}
			<form
				onsubmit={(event) => {
					event.preventDefault();
					void update('save');
				}}
				class="min-w-0 space-y-4"
				autocomplete="off"
				data-feedback-redact
			>
				{#if fromServer}
					<p class="text-sm">{m.accounts_zernio_server_key()}</p>
				{:else if needsKey}
					<FormField
						id="zernio-api-key"
						label={m.accounts_zernio_key()}
						description={replacing ? m.accounts_zernio_replace_hint() : undefined}
					>
						{#snippet children({ id, describedBy })}
							<Input
								{id}
								aria-describedby={describedBy}
								type="password"
								autocomplete="off"
								autocapitalize="none"
								spellcheck="false"
								required
								disabled={!!pending}
								bind:ref={keyField}
								bind:value={key}
								oninput={resetProfiles}
							/>
						{/snippet}
					</FormField>
					{#if replacing}
						<Button
							variant="outline"
							type="button"
							disabled={!!pending}
							onclick={() => replaceKey(false)}>{m.common_back()}</Button
						>
					{/if}
				{:else}
					<div class="flex flex-wrap items-center justify-between gap-2">
						<p class="text-sm">{m.accounts_zernio_saved()}</p>
						<div class="flex flex-wrap gap-2">
							<Button
								variant="outline"
								size="sm"
								type="button"
								disabled={!!pending}
								onclick={() => replaceKey(true)}>{m.accounts_zernio_replace()}</Button
							>
							<Button
								variant="ghost"
								size="sm"
								class="text-destructive"
								type="button"
								disabled={!!pending}
								onclick={() => (confirmRemoval = true)}>{m.accounts_zernio_remove()}</Button
							>
						</div>
					</div>
				{/if}
				{#if profiles?.length}
					<FormField
						id="zernio-profile"
						label={m.common_profile()}
						error={profileError}
						touched={!!profileError}
					>
						{#snippet children({ id, describedBy, invalid })}
							<AppSelect
								{id}
								ariaDescribedBy={describedBy}
								ariaInvalid={invalid}
								bind:value={profileID}
								options={profiles ?? []}
								placeholder={m.accounts_zernio_choose_profile()}
								disabled={!!pending}
								onValueChange={() => {
									profileError = '';
									error = '';
								}}
							/>
							{#if !existingProfileRequired}
								<Button
									variant="link"
									class="px-0"
									type="button"
									disabled={!!pending}
									onclick={resetProfiles}>{m.accounts_zernio_new_profile()}</Button
								>
							{/if}
						{/snippet}
					</FormField>
				{:else if profiles}
					<p class="text-sm">{m.accounts_zernio_no_profiles()}</p>
				{:else}
					<div class="flex flex-wrap items-center justify-between gap-x-2 text-sm">
						{#if settings.profile_id}
							<p class="wrap-anywhere">
								<span class="font-medium">{m.common_profile()}</span> · {settings.profile_name ||
									settings.profile_id}
							</p>
						{:else}
							<span>
								{existingProfileRequired
									? m.accounts_zernio_choose_profile()
									: m.accounts_zernio_new_profile()}
							</span>
						{/if}
						{#if !settings.profile_id || existingProfileRequired}
							<Button
								type="button"
								variant="link"
								class="px-0"
								disabled={!!pending}
								onclick={() => update('profiles')}
							>
								{pending === 'profiles'
									? m.common_loading()
									: settings.profile_id
										? m.accounts_zernio_choose_profile()
										: m.accounts_zernio_use_existing()}
							</Button>
						{/if}
					</div>
				{/if}
				<fieldset class="min-w-0 space-y-1">
					<legend class="text-sm font-medium">{m.accounts_zernio_networks()}</legend>
					<div class="grid gap-x-2 min-[320px]:grid-cols-2 sm:grid-cols-3">
						{#each settings.platforms as platform (platform)}
							{@const name = getPlatformName(platform)}
							<label
								class="flex min-h-11 cursor-pointer items-center gap-1 rounded-md text-sm hover:bg-accent min-[380px]:gap-2 min-[380px]:px-2 sm:px-1"
							>
								<Checkbox
									aria-label={name}
									checked={selected.includes(platform)}
									disabled={!!pending}
									onCheckedChange={(checked) => {
										selected = checked
											? [...selected, platform]
											: selected.filter((item) => item !== platform);
									}}
								/>
								{#if platform === 'youtube'}
									<YouTubeBrand />
								{:else}
									<span
										class={`flex size-6 shrink-0 items-center justify-center rounded-full ${getPlatformColor(platform)}`}
									>
										{#if platform === 'googlebusiness'}
											<PlatformGlyph platform="googlebusiness" class="size-3.5 text-white" />
										{:else}
											<PlatformIcon {platform} class="size-3.5 text-white" />
										{/if}
									</span>
								{/if}
								<span
									>{name}
									{#if platform === 'whatsapp'}
										<span class="block text-xs text-muted-foreground"
											>{m.accounts_messages_only()}</span
										>
									{/if}
								</span>
							</label>
						{/each}
					</div>
					{#if !selected.length}
						<p class="text-xs text-muted-foreground">{m.accounts_zernio_none_enabled()}</p>
					{/if}
				</fieldset>
				{#if error}<InlineNotice tone="error" message={error} />{/if}
				<Dialog.Footer>
					<Button type="button" variant="outline" disabled={pending === 'save'} onclick={onClose}
						>{m.common_cancel()}</Button
					>
					<Button type="submit" disabled={!!pending || missingRequiredProfile}
						>{pending === 'save' ? m.common_saving() : m.common_save()}</Button
					>
				</Dialog.Footer>
			</form>
		{:else if settingsQuery.isError}
			<InlineNotice tone="error" message={m.accounts_zernio_load_failed()}>
				{#snippet actions()}
					<Button variant="outline" type="button" onclick={() => settingsQuery.refetch()}
						>{m.common_retry()}</Button
					>
				{/snippet}
			</InlineNotice>
		{:else}
			<!-- The height of the loaded form, so the dialog opens at its final size. -->
			<div class="min-w-0 space-y-4" role="status">
				<span class="sr-only">{m.common_loading()}</span>
				<Skeleton class={serverKey ? 'h-5 w-2/3' : 'h-8'} />
				<Skeleton class="h-5 w-1/2" />
				<Skeleton class="h-84 sm:h-60" />
				<Skeleton class="ms-auto h-9 w-36" />
			</div>
		{/if}
		<DestructiveConfirmDialog
			bind:open={confirmRemoval}
			mark="stop"
			title={m.accounts_zernio_remove_title()}
			description={m.accounts_zernio_remove_body()}
			confirmLabel={m.accounts_zernio_remove()}
			onConfirm={removeKey}
		/>
	</Dialog.Content>
</Dialog.Root>
