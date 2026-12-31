<script lang="ts">
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { page } from '$app/state';
	import { isHostedEdition } from '#lib/edition.ts';
	import { onDestroy } from 'svelte';
	import { auth, type AuthIdentityToken } from '#lib/stores/auth.ts';
	import type { components } from '#lib/api/types.js';
	import { client } from '#lib/api/client.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import CopyButton from '#lib/components/copy-button.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import SettingsSaveBar from '#lib/components/settings-save-bar.svelte';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import * as Tabs from '@openpost/ui/components/tabs';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { instanceSettingCopy, instanceSettingOptionLabel } from '#lib/instance-setting-copy.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		adminQueryKeys,
		instanceSettingsQueryOptions,
		isAccountProvidersQueryKey,
		OpenPostQueryError,
		providerAppsQueryOptions
	} from '@openpost/query-catalog';
	import { adminQueryAPI } from '#lib/query/admin.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';

	type Setting = components['schemas']['InstanceSettingResponse'];
	type SettingUpdate = components['schemas']['InstanceSettingUpdateInput'];
	type SettingsResponse = components['schemas']['InstanceSettingsResponse'];
	type ProviderApp = components['schemas']['ProviderAppResponse'];
	type SectionID =
		| 'accounts'
		| 'billing'
		| 'email'
		| 'authentication'
		| 'features'
		| 'providers'
		| 'provider-apps';

	interface Props {
		active: boolean;
	}

	const providerDefinitions = $derived([
		{ value: 'x', label: 'X' },
		{ value: 'linkedin', label: 'LinkedIn' },
		{ value: 'threads', label: 'Threads' },
		{ value: 'facebook', label: 'Facebook Pages' },
		{ value: 'instagram', label: m.settings_configuration_instagram_facebook_app() },
		{ value: 'instagram:instagram_login', label: m.accounts_instagram_direct_app() },
		{ value: 'youtube', label: 'YouTube' },
		{ value: 'tiktok', label: 'TikTok' },
		{ value: 'mastodon', label: 'Mastodon' }
	]);

	let { active }: Props = $props();
	const unsavedChanges = getOptionalUnsavedChanges();
	let loaded = $state(false);
	let loading = $state(false);
	let loadAttempted = $state(false);
	let saving = $state(false);
	let providerSaving = $state(false);
	let error = $state('');
	const reportInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.instanceConfiguration
	);
	$effect(() => reportInitialLoad(active && !loaded && !error && (!loadAttempted || loading)));
	let selectedSection = $state<SectionID>(
		page.url.searchParams.get('section') === 'provider-apps' ? 'provider-apps' : 'accounts'
	);
	let response = $state<SettingsResponse | null>(null);
	const hosted = isHostedEdition();
	const canConfigureBilling = $derived(
		hosted && Boolean($auth.user?.is_admin && $auth.user.is_cloud_owner)
	);
	const settings = $derived(
		(response?.settings ?? []).filter((setting) => {
			if (setting.group === 'billing') return canConfigureBilling;
			return !hosted || setting.key !== 'OPENPOST_UPDATE_CHECK_ENABLED';
		})
	);
	let providerApps = $state<ProviderApp[]>([]);
	const providerEnvironment = $derived(
		providerApps.find((app) => app.provider_environment)?.provider_environment ?? ''
	);
	let drafts = $state<Record<string, string>>({});
	let originals = $state<Record<string, string>>({});
	let unsets = $state<Record<string, boolean>>({});

	let provider = $state('x');
	let providerName = $state('');
	let providerClientID = $state('');
	let providerConfigID = $state('');
	let providerClientSecret = $state('');
	let providerRedirectURI = $state('');
	let providerInstanceURL = $state('');
	let providerActive = $state(true);
	let editingProviderID = $state('');
	let editingProviderHasSecret = $state(false);
	let providerSnapshot = $state('');
	let deleteTarget = $state<ProviderApp | null>(null);
	let deleteDialogOpen = $state(false);
	let loadRequestSequence = 0;
	let operationGeneration = 0;
	let destroyed = false;

	const showBilling = $derived(settings.some((setting) => setting.group === 'billing'));
	const activeSection = $derived(
		selectedSection === 'billing' && !showBilling ? 'accounts' : selectedSection
	);
	const sections = $derived([
		{ id: 'accounts' as const, label: m.common_accounts() },
		...(showBilling ? [{ id: 'billing' as const, label: m.settings_billing() }] : []),
		{ id: 'email' as const, label: m.settings_configuration_email() },
		{
			id: 'authentication' as const,
			label: m.common_authentication()
		},
		{ id: 'features' as const, label: m.settings_configuration_features() },
		{
			id: 'providers' as const,
			label: m.settings_configuration_provider_behavior()
		},
		{
			id: 'provider-apps' as const,
			label: m.settings_configuration_provider_apps()
		}
	]);
	const visibleSettings = $derived(settings.filter((setting) => setting.group === activeSection));
	const settingsDirty = $derived.by(() =>
		settings.some((setting) => {
			if (unsets[setting.key]) return true;
			if (!setting.editable) return false;
			if (setting.secret) return Boolean(drafts[setting.key]?.trim());
			return (drafts[setting.key] ?? '') !== (originals[setting.key] ?? '');
		})
	);
	const providerDirty = $derived(loaded && providerFormSnapshot() !== providerSnapshot);
	const credentialLabels = $derived.by(() => {
		if (provider === 'instagram' || provider === 'facebook') {
			return {
				id: m.settings_configuration_meta_app_id(),
				secret: m.settings_configuration_meta_app_secret()
			};
		}
		if (provider === 'instagram:instagram_login') {
			return {
				id: m.settings_configuration_instagram_app_id(),
				secret: m.settings_configuration_instagram_app_secret()
			};
		}
		return { id: m.settings_sso_client_id(), secret: m.settings_sso_client_secret() };
	});
	const dirty = $derived(active && (settingsDirty || providerDirty));
	const providerOptions = $derived(
		providerDefinitions.map((definition) => ({
			value: definition.value,
			label: definition.label,
			disabled:
				definition.value !== 'mastodon' &&
				providerApps.some(
					(app) => providerDefinitionValue(app) === definition.value && app.id !== editingProviderID
				)
		}))
	);

	$effect(() => {
		if (active && !loaded && !loading && !loadAttempted) void load();
	});

	$effect(() => {
		unsavedChanges?.set('instance-configuration', dirty, m.settings_unsaved_changes());
		return () => unsavedChanges?.clear('instance-configuration');
	});

	async function load() {
		const sequence = ++loadRequestSequence;
		const settingsOptions = instanceSettingsQueryOptions(adminQueryAPI);
		const providersOptions = providerAppsQueryOptions(adminQueryAPI);
		const cachedSettings = queryClient.getQueryData<SettingsResponse>(settingsOptions.queryKey);
		const cachedProviders = queryClient.getQueryData<ProviderApp[]>(providersOptions.queryKey);
		if (
			cachedSettings !== undefined &&
			cachedProviders !== undefined &&
			(!loaded || (!settingsDirty && !providerDirty))
		) {
			applySettingsResponse(cachedSettings);
			providerApps = cachedProviders;
			resetProviderForm();
			loaded = true;
		}
		loading = !loaded;
		loadAttempted = true;
		error = '';
		try {
			const [settingsResult, providersResult] = await Promise.all([
				queryClient.fetchQuery(settingsOptions),
				queryClient.fetchQuery(providersOptions)
			]);
			if (destroyed || sequence !== loadRequestSequence) return;
			if (!settingsDirty && !providerDirty) {
				applySettingsResponse(settingsResult);
				providerApps = providersResult;
				resetProviderForm();
			}
			loaded = true;
		} catch (cause) {
			if (destroyed || sequence !== loadRequestSequence) return;
			if (cause instanceof OpenPostQueryError && (cause.status === 401 || cause.status === 403)) {
				queryClient.removeQueries({ queryKey: adminQueryKeys.all });
				response = null;
				providerApps = [];
				drafts = {};
				originals = {};
				unsets = {};
				loaded = false;
			}
			error = toUserMessage(cause, m.settings_configuration_load_failed());
		} finally {
			if (!destroyed && sequence === loadRequestSequence) loading = false;
		}
	}

	function retryLoad() {
		loadAttempted = false;
		void load();
	}

	function applySettingsResponse(next: SettingsResponse) {
		response = next;
		const nextDrafts: Record<string, string> = {};
		const nextOriginals: Record<string, string> = {};
		for (const setting of settings) {
			const value = setting.secret ? '' : (setting.value ?? '');
			nextDrafts[setting.key] = value;
			nextOriginals[setting.key] = value;
		}
		drafts = nextDrafts;
		originals = nextOriginals;
		unsets = {};
	}

	function updateDraft(key: string, value: string) {
		drafts = { ...drafts, [key]: value };
		unsets = { ...unsets, [key]: false };
	}

	function markUnset(key: string) {
		unsets = { ...unsets, [key]: true };
		drafts = { ...drafts, [key]: originals[key] ?? '' };
	}

	function undoUnset(key: string) {
		unsets = { ...unsets, [key]: false };
	}

	function actorIsCurrent(identity: AuthIdentityToken) {
		return auth.isIdentityCurrent(identity);
	}

	function operationIsCurrent(generation: number, identity: AuthIdentityToken) {
		return !destroyed && generation === operationGeneration && actorIsCurrent(identity);
	}

	// fallow-ignore-next-line complexity -- pre-existing hotspot, untouched by this change; flagged because the file was edited.
	async function saveSettings() {
		const generation = operationGeneration;
		const identity = auth.captureIdentity();
		if (!identity) return;
		const updates: SettingUpdate[] = [];
		for (const setting of settings) {
			if (unsets[setting.key]) {
				updates.push({ key: setting.key, unset: true });
				continue;
			}
			if (!setting.editable) continue;
			const value = drafts[setting.key] ?? '';
			if (setting.secret && value.trim()) updates.push({ key: setting.key, value });
			if (!setting.secret && value !== (originals[setting.key] ?? '')) {
				updates.push({ key: setting.key, value });
			}
		}
		if (!updates.length) return;
		saving = true;
		error = '';
		try {
			const { data, error: saveError } = await client.PUT('/admin/instance-settings', {
				body: { settings: updates }
			});
			if (saveError || !data) {
				throw new Error(m.settings_configuration_save_failed(), { cause: saveError });
			}
			if (!actorIsCurrent(identity)) return;
			queryClient.setQueryData(adminQueryKeys.instanceSettings(), data);
			if (!actorIsCurrent(identity)) return;
			await queryClient.invalidateQueries({
				queryKey: adminQueryKeys.updateStatus(),
				exact: true
			});
			if (!operationIsCurrent(generation, identity)) return;
			applySettingsResponse(data);
			showToast(m.settings_configuration_saved(), 'success');
		} catch (cause) {
			if (operationIsCurrent(generation, identity)) {
				error = toUserMessage(cause, m.settings_configuration_save_failed());
			}
		} finally {
			if (operationIsCurrent(generation, identity)) saving = false;
		}
	}

	function providerLabel(value: string) {
		return (
			providerDefinitions.find((definition) => definition.value === value)?.label ??
			getPlatformName(value)
		);
	}

	function providerDefinitionValue(app: ProviderApp) {
		return app.provider === 'instagram' && app.connection_mode === 'instagram_login'
			? 'instagram:instagram_login'
			: app.provider;
	}

	function providerFormSnapshot() {
		return JSON.stringify({
			provider,
			providerName,
			providerClientID,
			providerConfigID: provider === 'instagram' ? providerConfigID : undefined,
			providerClientSecret,
			providerRedirectURI,
			providerInstanceURL,
			providerActive,
			editingProviderID
		});
	}

	function resetProviderForm() {
		provider =
			providerDefinitions.find(
				(definition) =>
					definition.value === 'mastodon' ||
					!providerApps.some((app) => providerDefinitionValue(app) === definition.value)
			)?.value ?? 'mastodon';
		providerName = '';
		providerClientID = '';
		providerConfigID = '';
		providerClientSecret = '';
		providerRedirectURI = '';
		providerInstanceURL = '';
		providerActive = true;
		editingProviderID = '';
		editingProviderHasSecret = false;
		providerSnapshot = providerFormSnapshot();
	}

	function editProvider(app: ProviderApp) {
		if (!app.editable) return;
		provider = providerDefinitionValue(app);
		providerName = app.name ?? '';
		providerClientID = app.client_id;
		providerConfigID = app.config_id ?? '';
		providerClientSecret = '';
		providerRedirectURI = app.redirect_uri ?? '';
		providerInstanceURL = app.instance_url ?? '';
		providerActive = app.is_active;
		editingProviderID = app.id;
		editingProviderHasSecret = app.secret_configured;
		providerSnapshot = providerFormSnapshot();
	}

	function upsertProviderApp(current: ProviderApp[], saved: ProviderApp) {
		const existingIndex = current.findIndex((app) => app.id === saved.id);
		if (existingIndex < 0) return [...current, saved];
		return current.map((app) => (app.id === saved.id ? saved : app));
	}

	async function invalidateProviderCatalogues(identity: AuthIdentityToken) {
		if (!actorIsCurrent(identity)) return;
		queryClient.removeQueries({
			predicate: (query) => isAccountProvidersQueryKey(query.queryKey)
		});
		if (!actorIsCurrent(identity)) return;
		await queryClient.invalidateQueries({
			queryKey: adminQueryKeys.providerApps(),
			exact: true,
			refetchType: 'none'
		});
	}

	function providerFormInput(): components['schemas']['SaveProviderAppInputBody'] {
		return {
			provider: provider.split(':')[0],
			connection_mode: provider === 'instagram:instagram_login' ? 'instagram_login' : undefined,
			name: provider === 'mastodon' ? providerName.trim() : undefined,
			client_id: providerClientID.trim(),
			client_secret: providerClientSecret.trim() || undefined,
			config_id: provider === 'instagram' ? providerConfigID.trim() : undefined,
			redirect_uri: providerRedirectURI.trim() || undefined,
			instance_url: provider === 'mastodon' ? providerInstanceURL.trim() : undefined,
			is_active: providerActive
		};
	}

	async function saveProvider(event: SubmitEvent) {
		event.preventDefault();
		const generation = operationGeneration;
		const identity = auth.captureIdentity();
		if (!identity) return;
		providerSaving = true;
		error = '';
		try {
			const { data, error: saveError } = await client.POST('/admin/provider-apps', {
				body: providerFormInput()
			});
			if (saveError || !data?.app) {
				throw new Error(m.settings_configuration_provider_save_failed(), { cause: saveError });
			}
			if (!actorIsCurrent(identity)) return;
			const savedApp = data.app;
			queryClient.setQueryData<ProviderApp[]>(adminQueryKeys.providerApps(), (current) =>
				upsertProviderApp(current ?? [], savedApp)
			);
			await invalidateProviderCatalogues(identity);
			if (!operationIsCurrent(generation, identity)) return;
			providerApps = upsertProviderApp(providerApps, savedApp);
			try {
				const refreshedProviders = await queryClient.fetchQuery(
					providerAppsQueryOptions(adminQueryAPI)
				);
				if (!operationIsCurrent(generation, identity)) return;
				providerApps = refreshedProviders;
			} catch {
				if (operationIsCurrent(generation, identity)) {
					error = m.settings_configuration_load_failed();
				}
			}
			if (!operationIsCurrent(generation, identity)) return;
			resetProviderForm();
			showToast(m.settings_configuration_provider_saved(), 'success');
		} catch (cause) {
			if (operationIsCurrent(generation, identity)) {
				error = toUserMessage(cause, m.settings_configuration_provider_save_failed());
			}
		} finally {
			if (operationIsCurrent(generation, identity)) providerSaving = false;
		}
	}

	async function deleteProvider(): Promise<DestructiveActionOutcome> {
		if (!deleteTarget?.deletable) return { ok: false };
		const generation = operationGeneration;
		const identity = auth.captureIdentity();
		if (!identity) return { ok: false };
		const deletedID = deleteTarget.id;
		try {
			const { error: deleteError } = await client.DELETE('/admin/provider-apps/{id}', {
				params: { path: { id: deletedID } }
			});
			if (!actorIsCurrent(identity)) return { ok: false };
			if (deleteError) {
				return {
					ok: false,
					message: deleteError.detail ?? m.settings_configuration_provider_delete_failed()
				};
			}
			queryClient.setQueryData<ProviderApp[]>(adminQueryKeys.providerApps(), (current) =>
				current?.filter((provider) => provider.id !== deletedID)
			);
			await invalidateProviderCatalogues(identity);
			if (!operationIsCurrent(generation, identity)) return { ok: false };
			providerApps = providerApps.filter((provider) => provider.id !== deletedID);
			if (editingProviderID === deletedID) resetProviderForm();
			deleteTarget = null;
		} catch {
			if (!operationIsCurrent(generation, identity)) return { ok: false };
			return {
				ok: false,
				message: m.settings_configuration_provider_delete_failed()
			};
		}
		try {
			const refreshedProviders = await queryClient.fetchQuery(
				providerAppsQueryOptions(adminQueryAPI)
			);
			if (!operationIsCurrent(generation, identity)) return { ok: false };
			providerApps = refreshedProviders;
			return {
				ok: true,
				successMessage: m.settings_configuration_provider_deleted()
			};
		} catch {
			if (!operationIsCurrent(generation, identity)) return { ok: false };
			error = m.settings_configuration_load_failed();
			return {
				ok: true,
				successMessage: m.settings_configuration_provider_deleted()
			};
		}
	}

	function requestDeleteProvider(app: ProviderApp) {
		deleteTarget = app;
		deleteDialogOpen = true;
	}

	function sourceLabel(setting: Setting) {
		if (setting.source === 'environment') return m.settings_configuration_source_environment();
		if (setting.source === 'database') return m.settings_configuration_source_admin();
		return m.settings_configuration_source_default();
	}

	function hasDraftOverride(setting: Setting) {
		if (unsets[setting.key]) return false;
		if (setting.secret) return Boolean(drafts[setting.key]?.trim());
		return (drafts[setting.key] ?? '') !== (originals[setting.key] ?? '');
	}

	function sectionDescription(section: SectionID) {
		if (section === 'accounts')
			return hosted ? undefined : m.settings_configuration_accounts_body();
		if (section === 'billing') return m.settings_configuration_billing_body();
		if (section === 'email') return m.settings_configuration_email_body();
		if (section === 'authentication') return m.settings_configuration_authentication_body();
		if (section === 'features') return m.settings_configuration_features_body();
		if (section === 'providers') return m.settings_configuration_provider_behavior_body();
		return m.settings_configuration_provider_apps_body();
	}

	onDestroy(() => {
		destroyed = true;
		loadRequestSequence += 1;
		operationGeneration += 1;
	});
</script>

{#if loading && !loaded}
	<PageLoading layout="list" label={m.common_loading()} items={6} />
{:else if !loaded}
	<div class="space-y-3" data-testid="instance-configuration">
		<InlineNotice tone="error" message={error || m.settings_configuration_load_failed()} />
		<Button variant="outline" onclick={retryLoad}>{m.common_retry()}</Button>
	</div>
{:else}
	<div class="space-y-6" data-testid="instance-configuration">
		<Tabs.Root
			value={activeSection}
			onValueChange={(next) => (selectedSection = next as SectionID)}
			class="max-w-full"
		>
			<Tabs.List
				class="max-w-full overflow-x-auto"
				aria-label={m.settings_configuration_sections()}
			>
				{#each sections as section (section.id)}
					<Tabs.Trigger value={section.id}>{section.label}</Tabs.Trigger>
				{/each}
			</Tabs.List>
		</Tabs.Root>

		{#if error}
			<InlineNotice
				tone="warning"
				message={error}
				onDismiss={() => (error = '')}
				dismissLabel={m.common_dismiss()}
			>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={retryLoad}>{m.common_retry()}</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if response?.requires_restart}
			<InlineNotice tone="warning">
				<p class="font-medium">{m.settings_configuration_restart_required()}</p>
				<p class="mt-0.5 text-current/80">
					{m.settings_configuration_restart_required_body()}
				</p>
			</InlineNotice>
		{/if}

		{#if activeSection !== 'provider-apps'}
			<section class="space-y-4">
				<SectionHeader
					title={sections.find((section) => section.id === activeSection)?.label ?? ''}
					description={sectionDescription(activeSection)}
					themeIconRole="key"
				/>
				<div class="@container divide-y overflow-hidden rounded-xl border bg-background">
					{#each visibleSettings as setting (setting.key)}
						{@const copy = instanceSettingCopy(setting)}
						{@const environmentNoticeIsQuiet =
							!unsets[setting.key] &&
							!setting.database_override_configured &&
							!hasDraftOverride(setting)}
						<div
							class={[
								'grid gap-4 p-4 @2xl:grid-cols-[minmax(0,1fr)_minmax(14rem,20rem)] @2xl:items-start',
								unsets[setting.key] ? 'bg-muted/25' : ''
							]}
						>
							<div class="min-w-0">
								<div class="flex flex-wrap items-center gap-2">
									<Label for={'instance-setting-' + setting.key} class="font-medium">
										{copy.label}
									</Label>
									<Badge>
										{sourceLabel(setting)}
									</Badge>
									{#if setting.managed_by && !unsets[setting.key] && (setting.database_override_configured || hasDraftOverride(setting))}
										<Badge tone="warning">
											{setting.database_override_configured && !setting.requires_restart
												? m.settings_configuration_overrides_environment()
												: m.settings_configuration_will_override_environment()}
										</Badge>
									{/if}
									{#if setting.requires_restart}
										<Badge tone="warning">
											{m.settings_configuration_pending()}
										</Badge>
									{/if}
								</div>
								<p class="mt-1 max-w-[70ch] text-sm leading-5 text-muted-foreground">
									{copy.description}
								</p>
								{#if setting.environment_variables?.length}
									<div class="mt-2 flex flex-wrap gap-1.5">
										{#each setting.environment_variables as variable (variable)}
											<code
												class="max-w-full rounded bg-muted px-1.5 py-0.5 font-mono text-xs [overflow-wrap:anywhere] text-muted-foreground"
												>{variable}</code
											>
										{/each}
									</div>
								{/if}
								{#if setting.managed_by && environmentNoticeIsQuiet}
									<p class="mt-2 flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
										<ThemeIcon role="help" class="mt-0.5 size-3.5 shrink-0" />
										<span class="min-w-0 [overflow-wrap:anywhere]"
											>{m.settings_configuration_environment_value_set_body({
												source: setting.managed_by
											})}</span
										>
									</p>
								{:else if setting.managed_by}
									<InlineNotice
										tone={!unsets[setting.key] &&
										(setting.database_override_configured || hasDraftOverride(setting))
											? 'warning'
											: 'info'}
										class="mt-3 [overflow-wrap:anywhere]"
									>
										{#if unsets[setting.key]}
											<p class="font-medium">
												{m.settings_configuration_environment_will_resume()}
											</p>
											<p class="mt-0.5 text-current/80">
												{m.settings_configuration_environment_will_resume_body({
													source: setting.managed_by
												})}
											</p>
										{:else if setting.database_override_configured && setting.requires_restart}
											<p class="font-medium">
												{m.settings_configuration_override_pending_restart()}
											</p>
											<p class="mt-0.5 text-current/80">
												{m.settings_configuration_override_pending_restart_body({
													source: setting.managed_by
												})}
											</p>
										{:else if setting.database_override_configured}
											<p class="font-medium">
												{m.settings_configuration_overriding_environment()}
											</p>
											<p class="mt-0.5 text-current/80">
												{m.settings_configuration_overriding_environment_body({
													source: setting.managed_by
												})}
											</p>
										{:else if hasDraftOverride(setting)}
											<p class="font-medium">
												{m.settings_configuration_will_override_environment_value()}
											</p>
											<p class="mt-0.5 text-current/80">
												{m.settings_configuration_will_override_environment_body({
													source: setting.managed_by
												})}
											</p>
										{/if}
									</InlineNotice>
								{/if}
							</div>

							<div class="min-w-0 space-y-2">
								{#if setting.type === 'boolean'}
									<label
										class="flex min-h-11 items-center justify-between gap-3 rounded-md border bg-muted/15 px-3 text-sm"
									>
										<span>
											{drafts[setting.key] === 'true'
												? m.settings_configuration_enabled()
												: m.settings_configuration_disabled()}
										</span>
										<Checkbox
											id={'instance-setting-' + setting.key}
											checked={drafts[setting.key] === 'true'}
											disabled={!setting.editable || unsets[setting.key]}
											onCheckedChange={(value) =>
												updateDraft(setting.key, value === true ? 'true' : 'false')}
										/>
									</label>
								{:else if setting.type === 'enum'}
									<AppSelect
										id={'instance-setting-' + setting.key}
										value={drafts[setting.key] ?? ''}
										options={(setting.options ?? []).map((option) => ({
											value: option.value,
											label: instanceSettingOptionLabel(setting.key, option.value, option.label)
										}))}
										disabled={!setting.editable || unsets[setting.key]}
										onValueChange={(value) => updateDraft(setting.key, value)}
									/>
								{:else}
									<Input
										id={'instance-setting-' + setting.key}
										type={setting.secret
											? 'password'
											: setting.type === 'integer'
												? 'number'
												: 'text'}
										value={drafts[setting.key] ?? ''}
										placeholder={setting.secret && setting.secret_configured
											? m.settings_configuration_secret_configured()
											: ''}
										disabled={!setting.editable || unsets[setting.key]}
										autocomplete={setting.secret ? 'new-password' : undefined}
										oninput={(event) => updateDraft(setting.key, event.currentTarget.value)}
									/>
								{/if}
								{#if setting.database_override_configured}
									{#if unsets[setting.key]}
										<div
											class="flex items-center justify-between gap-2 text-xs text-muted-foreground"
										>
											<span>
												{setting.managed_by
													? m.settings_configuration_will_use_environment({
															source: setting.managed_by
														})
													: m.settings_configuration_will_use_fallback()}
											</span>
											<Button variant="ghost" size="sm" onclick={() => undoUnset(setting.key)}>
												<ThemeIcon role="refresh" class="size-3.5" />
												{m.common_undo()}
											</Button>
										</div>
									{:else}
										<Button variant="ghost" size="sm" onclick={() => markUnset(setting.key)}>
											<ThemeIcon role="refresh" class="size-3.5" />
											{setting.managed_by
												? m.settings_configuration_use_environment()
												: m.settings_configuration_use_fallback()}
										</Button>
									{/if}
								{/if}
							</div>
						</div>
					{/each}
				</div>
			</section>
		{:else}
			<section class="space-y-6">
				<SectionHeader title={m.settings_configuration_provider_apps()} />
				<InlineNotice tone="info">
					{m.settings_configuration_provider_restart_note()}
				</InlineNotice>

				<div class="overflow-hidden rounded-xl border bg-background">
					<div
						class="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-4 py-3"
					>
						<h3 class="font-medium">
							{m.settings_configuration_configured_apps()}
						</h3>
						{#if providerEnvironment}
							<p class="text-xs text-muted-foreground">
								{m.settings_configuration_provider_environment()}:
								<code class="font-mono text-foreground"
									><bdi dir="ltr">{providerEnvironment}</bdi></code
								>
							</p>
						{/if}
					</div>
					{#if providerApps.length === 0}
						<p class="p-4 text-sm text-muted-foreground">
							{m.settings_configuration_no_provider_apps()}
						</p>
					{:else}
						<div class="divide-y">
							{#each providerApps as app (app.id)}
								<div class="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
									<div class="min-w-0 flex-1">
										<div class="flex flex-wrap items-center gap-2">
											<p class="font-medium">{providerLabel(providerDefinitionValue(app))}</p>
											<Badge>
												{app.source === 'environment'
													? m.settings_configuration_source_environment()
													: m.settings_configuration_source_admin()}
											</Badge>
											{#if !app.is_active}
												<Badge>
													{m.settings_configuration_disabled()}
												</Badge>
											{/if}
										</div>
										{#if app.client_id}
											<p class="mt-1 truncate text-sm text-muted-foreground">
												<bdi dir="ltr">{app.client_id}</bdi>
											</p>
										{:else if app.bot_username}
											<p class="mt-1 truncate text-sm text-muted-foreground">
												<bdi dir="ltr">@{app.bot_username}</bdi>
											</p>
										{/if}
										{#if app.config_id && providerDefinitionValue(app) === 'instagram'}
											<p class="mt-1 text-xs wrap-anywhere text-muted-foreground">
												{m.settings_configuration_instagram_config_id()}
												<bdi dir="ltr">{app.config_id}</bdi>
											</p>
										{/if}
										{#if app.instance_url}
											<p class="mt-1 truncate text-xs text-muted-foreground">
												<bdi dir="ltr">{app.instance_url}</bdi>
											</p>
										{/if}
										{#if app.app_fingerprint || app.instance_fingerprint}
											<dl class="mt-2 space-y-1.5 text-xs">
												{#if app.app_fingerprint}
													<div class="flex max-w-full items-center gap-2">
														<div class="min-w-0">
															<dt class="text-muted-foreground">
																{m.settings_configuration_app_fingerprint()}
															</dt>
															<dd class="font-mono leading-5 break-all">
																<bdi dir="ltr">{app.app_fingerprint}</bdi>
															</dd>
														</div>
														<div class="shrink-0">
															<CopyButton
																type="button"
																value={app.app_fingerprint}
																scopeKey={`${app.id}:app-fingerprint`}
																label={m.settings_configuration_copy_app_fingerprint()}
																fallbackLabel={m.settings_configuration_app_fingerprint()}
																errorMessage={m.interaction_copy_failed()}
																variant="ghost"
																size="sm"
																compact
															/>
														</div>
													</div>
												{/if}
												{#if app.instance_fingerprint}
													<div class="flex max-w-full items-center gap-2">
														<div class="min-w-0">
															<dt class="text-muted-foreground">
																{m.settings_configuration_instance_fingerprint()}
															</dt>
															<dd class="font-mono leading-5 break-all">
																<bdi dir="ltr">{app.instance_fingerprint}</bdi>
															</dd>
														</div>
														<div class="shrink-0">
															<CopyButton
																type="button"
																value={app.instance_fingerprint}
																scopeKey={`${app.id}:instance-fingerprint`}
																label={m.settings_configuration_copy_instance_fingerprint()}
																fallbackLabel={m.settings_configuration_instance_fingerprint()}
																errorMessage={m.interaction_copy_failed()}
																variant="ghost"
																size="sm"
																compact
															/>
														</div>
													</div>
												{/if}
											</dl>
										{/if}
										{#if app.shadowed_by_environment}
											<div class="mt-2">
												<Badge tone="warning">
													{m.settings_configuration_database_fallback()}
												</Badge>
											</div>
										{/if}
									</div>
									<div class="flex shrink-0 gap-2">
										{#if app.editable}
											<Button variant="outline" size="sm" onclick={() => editProvider(app)}>
												<ThemeIcon role="edit" class="size-3.5" />
												{m.common_edit()}
											</Button>
										{/if}
										{#if app.deletable}
											<Button
												variant="ghost"
												size="sm"
												class="text-destructive hover:text-destructive"
												onclick={() => requestDeleteProvider(app)}
											>
												<ThemeIcon role="delete" class="size-3.5" />
												{m.common_delete()}
											</Button>
										{/if}
										{#if !app.editable && !app.deletable}
											<span class="text-xs text-muted-foreground">
												{m.settings_configuration_environment_locked()}
											</span>
										{/if}
									</div>
								</div>
							{/each}
						</div>
					{/if}
				</div>

				<form class="space-y-4 rounded-xl border bg-muted/10 p-4" onsubmit={saveProvider}>
					<div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
						<div>
							<h3 class="font-medium">
								{editingProviderID
									? m.settings_configuration_edit_provider()
									: m.settings_configuration_add_provider()}
							</h3>
						</div>
						{#if editingProviderID}
							<Button variant="ghost" size="sm" type="button" onclick={resetProviderForm}>
								<ThemeIcon role="add" class="size-3.5" />
								{m.settings_configuration_add_another()}
							</Button>
						{/if}
					</div>
					{#if provider === 'tiktok'}
						<InlineNotice tone="warning">
							{m.settings_configuration_tiktok_approval_notice()}
							<a
								class="mt-1 flex min-h-11 w-fit items-center underline underline-offset-4"
								href="https://developers.tiktok.com/doc/content-sharing-guidelines/"
								target="_blank"
								rel="noopener noreferrer"
							>
								{m.settings_configuration_tiktok_approval_link()}
							</a>
						</InlineNotice>
					{/if}
					<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<div class="min-w-0 space-y-2">
							<Label for="provider-app-provider">{m.common_provider()}</Label>
							<AppSelect
								id="provider-app-provider"
								bind:value={provider}
								options={providerOptions}
								disabled={Boolean(editingProviderID)}
							/>
						</div>
						<div class="space-y-2">
							<Label for="provider-app-client-id">{credentialLabels.id}</Label>
							<Input id="provider-app-client-id" bind:value={providerClientID} required />
						</div>
						<div class="space-y-2">
							<Label for="provider-app-secret">{credentialLabels.secret}</Label>
							<Input
								id="provider-app-secret"
								type="password"
								bind:value={providerClientSecret}
								autocomplete="new-password"
								placeholder={editingProviderID && editingProviderHasSecret
									? m.settings_configuration_secret_keep()
									: ''}
							/>
						</div>
						<div class="space-y-2">
							<Label for="provider-app-callback">{m.settings_configuration_callback()}</Label>
							<Input
								id="provider-app-callback"
								bind:value={providerRedirectURI}
								placeholder={m.settings_configuration_callback_auto()}
							/>
						</div>
						{#if provider === 'instagram'}
							<div class="space-y-2 sm:col-span-2">
								<Label for="provider-app-config-id"
									>{m.settings_configuration_instagram_config_id()}</Label
								>
								<Input
									id="provider-app-config-id"
									dir="ltr"
									inputmode="numeric"
									autocomplete="off"
									aria-describedby="provider-app-config-hint"
									bind:value={providerConfigID}
								/>
								<p
									id="provider-app-config-hint"
									class="text-sm wrap-anywhere text-muted-foreground"
								>
									{m.settings_configuration_instagram_config_hint()}
									<a
										class="inline-flex items-center underline underline-offset-4 [@media(pointer:coarse)]:min-h-11"
										href="https://openpo.st/docs/self-hosting/integrations/instagram#configure-the-meta-app"
										target="_blank"
										rel="noopener noreferrer"
									>
										{m.accounts_instagram_native_setup()}
									</a>
								</p>
							</div>
						{:else if provider === 'mastodon'}
							<div class="space-y-2">
								<Label for="provider-app-name">{m.settings_configuration_app_name()}</Label>
								<Input id="provider-app-name" bind:value={providerName} />
							</div>
							<div class="space-y-2">
								<Label for="provider-app-instance">{m.common_instance_url()}</Label>
								<Input
									id="provider-app-instance"
									type="url"
									bind:value={providerInstanceURL}
									required
									disabled={Boolean(editingProviderID)}
								/>
							</div>
						{/if}
					</div>
					<SettingSwitch
						id="provider-active"
						label={m.settings_configuration_provider_active()}
						bind:checked={providerActive}
					/>
					<div class="flex justify-end">
						<Button type="submit" disabled={providerSaving || !providerClientID.trim()}>
							{#if providerSaving}<ProtectedIcon
									icon="loading"
									class="size-4 animate-spin motion-reduce:animate-none"
								/>{/if}
							{editingProviderID
								? m.settings_configuration_save_provider()
								: m.settings_configuration_add_provider()}
						</Button>
					</div>
				</form>
			</section>
		{/if}

		{#if settingsDirty}
			<SettingsSaveBar
				{dirty}
				{saving}
				label={m.settings_configuration_save()}
				savingLabel={m.settings_configuration_saving()}
				onSave={saveSettings}
			/>
		{/if}
	</div>
{/if}

<DestructiveConfirmDialog
	bind:open={deleteDialogOpen}
	title={m.settings_configuration_delete_provider()}
	description={m.settings_configuration_delete_provider_body({
		provider: deleteTarget ? providerLabel(providerDefinitionValue(deleteTarget)) : ''
	})}
	confirmLabel={m.common_delete()}
	onConfirm={deleteProvider}
/>
