<script lang="ts">
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		externalAdminApplicationsQueryOptions,
		externalApplicationQueryKeys
	} from '@openpost/query-catalog';
	import { client } from '#lib/api/client.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { externalApplicationQueryAPI } from '#lib/query/external-applications.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { Textarea } from '@openpost/ui/components/textarea';
	import * as Select from '@openpost/ui/components/select';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import SettingGroup from '#lib/components/setting-group.svelte';
	import SettingRow from '#lib/components/setting-row.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { components } from '#lib/api/types.js';

	type Application = components['schemas']['ExternalApplicationResponse'];
	const scopeOptions = [
		'workspace:read',
		'accounts:read',
		'publications:read',
		'drafts:write',
		'media:read',
		'media:write',
		'publications:schedule',
		'publications:publish',
		'publications:cancel',
		'events:subscribe'
	];

	const applicationsQuery = createQuery(() =>
		externalAdminApplicationsQueryOptions(externalApplicationQueryAPI)
	);
	let applications = $derived<Application[]>(applicationsQuery.data ?? []);
	let loading = $derived(applicationsQuery.isPending);
	let busy = $state(false);
	let actionError = $state('');
	let error = $derived(actionError || readQueryErrorMessage(applicationsQuery.error) || '');
	let name = $state('');
	let clientType = $state<'public' | 'confidential'>('public');
	let redirectURIs = $state('');
	let selectedScopes = $state<string[]>([...scopeOptions]);
	let createdClientID = $state('');
	let revealedSecret = $state('');
	let pendingRevokeID = $state('');
	let revokeOpen = $state(false);

	function toggleScope(scope: string) {
		selectedScopes = selectedScopes.includes(scope)
			? selectedScopes.filter((value) => value !== scope)
			: [...selectedScopes, scope];
	}

	async function registerApplication() {
		busy = true;
		actionError = '';
		createdClientID = '';
		revealedSecret = '';
		const redirects = redirectURIs
			.split(/\s+/)
			.map((value) => value.trim())
			.filter(Boolean);
		const { data, error: apiError } = await client.POST('/admin/external-applications', {
			body: {
				name: name.trim(),
				client_type: clientType,
				redirect_uris: redirects,
				allowed_scopes: selectedScopes
			}
		});
		if (apiError || !data) {
			actionError = apiError?.detail ?? m.settings_external_apps_create_failed();
		} else {
			createdClientID = data.application.client_id;
			revealedSecret = data.client_secret ?? '';
			name = '';
			redirectURIs = '';
			await queryClient.invalidateQueries({
				queryKey: externalApplicationQueryKeys.adminApplications(),
				exact: true
			});
		}
		busy = false;
	}

	async function rotateSecret(applicationID: string) {
		busy = true;
		actionError = '';
		const { data, error: apiError } = await client.POST(
			'/admin/external-applications/{id}/rotate-secret',
			{ params: { path: { id: applicationID } } }
		);
		if (apiError || !data?.client_secret) {
			actionError = apiError?.detail ?? m.settings_external_apps_rotate_failed();
		} else {
			createdClientID = applications.find((app) => app.id === applicationID)?.client_id ?? '';
			revealedSecret = data.client_secret;
		}
		busy = false;
	}

	function requestRevoke(applicationID: string) {
		pendingRevokeID = applicationID;
		revokeOpen = true;
	}

	async function confirmRevoke() {
		const { error: apiError } = await client.DELETE('/admin/external-applications/{id}', {
			params: { path: { id: pendingRevokeID } }
		});
		if (apiError) return { ok: false, message: apiError.detail ?? m.settings_action_failed() };
		await queryClient.invalidateQueries({
			queryKey: externalApplicationQueryKeys.adminApplications(),
			exact: true
		});
		pendingRevokeID = '';
		return { ok: true };
	}
</script>

<div id="external-applications" class="scroll-mt-24 border-t pt-6">
	<SectionHeader title={m.settings_external_apps()} class="mb-4" />

	{#if error}<InlineNotice tone="error" message={error} class="mb-4" />{/if}
	{#if revealedSecret}
		<InlineNotice tone="warning" class="mb-4">
			<p class="font-medium">{m.settings_external_apps_copy_secret()}</p>
			<p class="mt-2 font-mono text-xs break-all">{createdClientID}</p>
			<p class="mt-1 font-mono text-xs break-all" data-feedback-redact>{revealedSecret}</p>
		</InlineNotice>
	{/if}

	<SettingGroup>
		<SettingRow for="external-app-name" label={m.settings_external_app_name()}>
			<Input id="external-app-name" bind:value={name} placeholder="Content workflow" />
		</SettingRow>
		<SettingRow for="external-app-type" label={m.settings_external_app_type()}>
			<Select.Root type="single" bind:value={clientType}>
				<Select.Trigger id="external-app-type" class="w-full">
					{clientType === 'public'
						? m.settings_external_app_public()
						: m.settings_external_app_confidential()}
				</Select.Trigger>
				<Select.Content>
					<Select.Item value="public">{m.settings_external_app_public()}</Select.Item>
					<Select.Item value="confidential">{m.settings_external_app_confidential()}</Select.Item>
				</Select.Content>
			</Select.Root>
		</SettingRow>
		<div class="space-y-2 py-4">
			<Label for="external-app-redirects">{m.settings_external_app_redirects()}</Label>
			<Textarea
				id="external-app-redirects"
				bind:value={redirectURIs}
				placeholder="https://app.example.com/oauth/callback"
				rows={3}
			/>
			<p class="text-xs text-muted-foreground">{m.settings_external_app_redirects_body()}</p>
		</div>
		<fieldset class="space-y-2 py-4">
			<legend class="text-sm font-medium">{m.settings_external_app_scopes()}</legend>
			<div class="grid gap-x-6 sm:grid-cols-2">
				{#each scopeOptions as scope (scope)}
					<Label
						class="flex min-h-9 min-w-0 items-center gap-2 font-mono text-xs [@media(pointer:coarse)]:min-h-11"
					>
						<Checkbox
							checked={selectedScopes.includes(scope)}
							onCheckedChange={() => toggleScope(scope)}
						/>
						<span class="min-w-0 wrap-anywhere">{scope}</span>
					</Label>
				{/each}
			</div>
		</fieldset>
		<div class="py-4">
			<Button
				onclick={registerApplication}
				disabled={busy || !name.trim() || !redirectURIs.trim() || selectedScopes.length === 0}
			>
				{m.settings_external_app_register()}
			</Button>
		</div>
	</SettingGroup>

	<div class="border-t">
		{#if loading}
			<div class="py-4">
				<PageLoading layout="list" label={m.common_loading()} items={2} />
			</div>
		{:else if applications.length === 0}
			<p class="py-4 text-sm text-muted-foreground">
				{m.settings_external_apps_empty()}
			</p>
		{:else}
			<ul class="divide-y">
				{#each applications as application (application.id)}
					<li class="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
						<div class="min-w-0">
							<p class="text-sm font-medium wrap-anywhere">{application.name}</p>
							<p class="mt-1 font-mono text-xs break-all text-muted-foreground">
								{application.client_id}
							</p>
							<p class="mt-1 text-xs text-muted-foreground">{application.client_type}</p>
						</div>
						{#if !application.revoked_at}
							<div class="flex shrink-0 flex-wrap gap-2">
								{#if application.client_type === 'confidential'}
									<Button
										variant="outline"
										size="sm"
										disabled={busy}
										onclick={() => rotateSecret(application.id)}
									>
										{m.settings_external_app_rotate()}
									</Button>
								{/if}
								<Button
									variant="ghost"
									size="sm"
									class="text-destructive hover:text-destructive"
									onclick={() => requestRevoke(application.id)}
								>
									{m.settings_revoke()}
								</Button>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</div>

<DestructiveConfirmDialog
	bind:open={revokeOpen}
	mark="stop"
	title={m.settings_external_app_revoke_title()}
	description={m.settings_external_app_revoke_body()}
	confirmLabel={m.settings_revoke()}
	onConfirm={confirmRevoke}
/>
