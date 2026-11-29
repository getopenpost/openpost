<script lang="ts">
	import { toUserMessage } from '$lib/errors';
	import { onDestroy } from 'svelte';
	import { get } from 'svelte/store';
	import { client } from '$lib/api/client';
	import { auth } from '$lib/stores/auth';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import {
		authQueryKeys,
		organizationIdentityAuditQueryOptions,
		organizationIdentityProvidersQueryOptions,
		organizationQueryKeys,
		organizationSSODomainsQueryOptions,
		organizationSSOPolicyQueryOptions,
		OpenPostQueryError
	} from '@openpost/query-catalog';
	import {
		invalidateOrganizationIdentityDependencies,
		organizationQueryAPI
	} from '$lib/query/organizations';
	import { queryClient } from '$lib/query/client';
	import type { components } from '$lib/api/types';
	import { Button } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import AppSelect from '$lib/components/app-select.svelte';
	import InlineNotice from '$lib/components/inline-notice.svelte';
	import PageLoading from '$lib/components/page-loading.svelte';
	import SectionHeader from '$lib/components/section-header.svelte';
	import SettingsSaveBar from '$lib/components/settings-save-bar.svelte';
	import FieldFeedback from '$lib/components/field-feedback.svelte';
	import { ProtectedIcon, ThemeIcon } from '$lib/themes/icons';
	import { m } from '$lib/paraglide/messages';
	import { getOptionalUnsavedChanges } from '$lib/unsaved-changes.svelte';
	import {
		normalizeOrganizationAPITokenMode,
		type OrganizationAPITokenMode
	} from '$lib/components/organization-sso-policy';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '$lib/settings-initial-load.svelte';

	type Provider = components['schemas']['OIDCProviderAdminResponse'];
	type Policy = components['schemas']['Policy'];
	type Domain = components['schemas']['IdentityProviderDomain'];
	type AuditEvent = components['schemas']['IdentityAuditEvent'];

	interface Props {
		organizationID: string;
		active: boolean;
	}

	let { organizationID, active }: Props = $props();
	let providers = $state<Provider[]>([]);
	let domains = $state<Domain[]>([]);
	let auditEvents = $state<AuditEvent[]>([]);
	let policy = $state<Policy | null>(null);
	let loading = $state(false);
	let busy = $state('');
	let error = $state('');
	let notice = $state('');
	let loadedKey = $state('');
	let loadSequence = 0;
	let mutationSequence = 0;
	let mutationScope = '';
	const reportInitialLoad = registerSettingsInitialLoad(SETTINGS_INITIAL_LOAD_PARTICIPANT.sso);
	$effect(() =>
		reportInitialLoad(Boolean(active && organizationID && !error && loadedKey !== organizationID))
	);
	const blankProviderForm = {
		providerID: '',
		providerName: '',
		issuer: '',
		clientID: '',
		clientSecret: '',
		scopes: 'openid profile email',
		emailClaim: 'email',
		nameClaim: 'name',
		pictureClaim: 'picture',
		useUserInfo: false,
		requireVerifiedEmail: true,
		jitEnabled: false,
		providerActive: true
	};
	const blankProviderSnapshot = JSON.stringify(blankProviderForm);

	let providerID = $state(blankProviderForm.providerID);
	let providerName = $state(blankProviderForm.providerName);
	let issuer = $state(blankProviderForm.issuer);
	let clientID = $state(blankProviderForm.clientID);
	let clientSecret = $state(blankProviderForm.clientSecret);
	let scopes = $state(blankProviderForm.scopes);
	let emailClaim = $state(blankProviderForm.emailClaim);
	let nameClaim = $state(blankProviderForm.nameClaim);
	let pictureClaim = $state(blankProviderForm.pictureClaim);
	let useUserInfo = $state(blankProviderForm.useUserInfo);
	let requireVerifiedEmail = $state(blankProviderForm.requireVerifiedEmail);
	let jitEnabled = $state(blankProviderForm.jitEnabled);
	let providerActive = $state(blankProviderForm.providerActive);

	let policyMode = $state<'disabled' | 'optional' | 'required'>('disabled');
	let acceptedProviderIDs = $state<string[]>([]);
	let assuranceHours = $state(12);
	let passwordLoginAllowed = $state(true);
	let apiTokenMode = $state<OrganizationAPITokenMode>('scoped');
	let maxTokenDays = $state(30);
	let requireTokenReauth = $state(true);

	let domainName = $state('');
	let domainProviderID = $state('');
	let pendingDNS = $state<{ name: string; value: string } | null>(null);
	let savedPolicySnapshot = $state('');
	let savedProviderSnapshot = $state('');
	const unsavedChanges = getOptionalUnsavedChanges();

	function organizationPolicyMode(value: string): typeof policyMode {
		switch (value) {
			case 'optional':
				return 'optional';
			case 'required':
				return 'required';
			default:
				return 'disabled';
		}
	}
	const policySnapshot = $derived(
		JSON.stringify({
			policyMode,
			acceptedProviderIDs,
			assuranceHours,
			passwordLoginAllowed,
			apiTokenMode,
			maxTokenDays,
			requireTokenReauth
		})
	);
	const providerDraftDirty = $derived(
		providerID
			? providerFormSnapshot() !== savedProviderSnapshot
			: providerFormSnapshot() !== blankProviderSnapshot
	);
	const hasLocalDrafts = $derived(
		providerDraftDirty ||
			Boolean(domainName.trim()) ||
			(Boolean(savedPolicySnapshot) && policySnapshot !== savedPolicySnapshot)
	);
	const dirty = $derived(active && hasLocalDrafts);
	const policyDirty = $derived(
		Boolean(savedPolicySnapshot) && policySnapshot !== savedPolicySnapshot
	);
	let providerTouched = $state(false);
	let domainTouched = $state(false);
	const providerError = $derived.by(() => {
		if (!providerName.trim()) return m.settings_sso_provider_name_required();
		if (!/^https:\/\/\S+$/.test(issuer.trim())) return m.settings_sso_issuer_invalid();
		if (!clientID.trim()) return m.settings_sso_client_id_required();
		if (!providerID && !clientSecret.trim()) return m.settings_sso_client_secret_required();
		return '';
	});
	const domainError = $derived(
		/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(domainName.trim())
			? ''
			: m.settings_sso_domain_invalid()
	);

	function currentPolicyValues() {
		return {
			policyMode,
			acceptedProviderIDs: [...acceptedProviderIDs],
			assuranceHours,
			passwordLoginAllowed,
			apiTokenMode,
			maxTokenDays,
			requireTokenReauth
		};
	}
	let savedPolicyValues = $state.raw<ReturnType<typeof currentPolicyValues> | null>(null);

	function discardPolicy() {
		const saved = savedPolicyValues;
		if (!saved) return;
		policyMode = saved.policyMode;
		acceptedProviderIDs = [...saved.acceptedProviderIDs];
		assuranceHours = saved.assuranceHours;
		passwordLoginAllowed = saved.passwordLoginAllowed;
		apiTokenMode = saved.apiTokenMode;
		maxTokenDays = saved.maxTokenDays;
		requireTokenReauth = saved.requireTokenReauth;
	}

	$effect(() => {
		const key = active ? organizationID : '';
		if (key !== mutationScope) {
			mutationScope = key;
			mutationSequence += 1;
			busy = '';
			notice = '';
		}
		if (key && key !== loadedKey) void load(key);
	});

	onDestroy(() => {
		loadSequence += 1;
		mutationSequence += 1;
	});

	$effect(() => {
		unsavedChanges?.set('organization-sso', dirty, m.settings_unsaved_changes());
		return () => unsavedChanges?.clear('organization-sso');
	});

	function applyLoadedConfiguration(
		targetOrganizationID: string,
		providerResult: Provider[],
		policyResult: Policy,
		domainResult: Domain[],
		auditResult: AuditEvent[]
	) {
		providers = providerResult;
		domains = domainResult;
		auditEvents = auditResult;
		policy = policyResult;
		policyMode = organizationPolicyMode(policyResult.mode);
		acceptedProviderIDs = policyResult.provider_ids ?? [];
		assuranceHours = Math.max(1, Math.round(policyResult.assurance_max_age_seconds / 3600));
		passwordLoginAllowed = policyResult.password_login_allowed;
		apiTokenMode = normalizeOrganizationAPITokenMode(policyResult.api_token_mode);
		maxTokenDays = Math.max(1, Math.round(policyResult.max_token_lifetime_seconds / 86400));
		requireTokenReauth = policyResult.require_token_reauth;
		savedPolicySnapshot = policySnapshot;
		savedPolicyValues = currentPolicyValues();
		if (!domainProviderID && providerResult[0]) domainProviderID = providerResult[0].id;
		loadedKey = targetOrganizationID;
	}

	async function load(targetOrganizationID = organizationID) {
		if (!targetOrganizationID) return;
		const sequence = ++loadSequence;
		if (loadedKey && loadedKey !== targetOrganizationID) {
			providers = [];
			domains = [];
			auditEvents = [];
			policy = null;
			resetProviderForm();
			domainProviderID = '';
			pendingDNS = null;
			loadedKey = '';
		}
		const providerOptions = organizationIdentityProvidersQueryOptions(
			organizationQueryAPI,
			targetOrganizationID
		);
		const policyOptions = organizationSSOPolicyQueryOptions(
			organizationQueryAPI,
			targetOrganizationID
		);
		const domainOptions = organizationSSODomainsQueryOptions(
			organizationQueryAPI,
			targetOrganizationID
		);
		const auditOptions = organizationIdentityAuditQueryOptions(
			organizationQueryAPI,
			targetOrganizationID,
			20
		);
		const cachedProviders = queryClient.getQueryData<Provider[]>(providerOptions.queryKey);
		const cachedPolicy = queryClient.getQueryData<Policy>(policyOptions.queryKey);
		const cachedDomains = queryClient.getQueryData<Domain[]>(domainOptions.queryKey);
		const cachedAudit = queryClient.getQueryData<AuditEvent[]>(auditOptions.queryKey);
		if (
			cachedProviders !== undefined &&
			cachedPolicy !== undefined &&
			cachedDomains !== undefined &&
			cachedAudit !== undefined &&
			(loadedKey !== targetOrganizationID || !hasLocalDrafts)
		) {
			applyLoadedConfiguration(
				targetOrganizationID,
				cachedProviders,
				cachedPolicy,
				cachedDomains,
				cachedAudit
			);
		}
		loading = loadedKey !== targetOrganizationID;
		error = '';
		try {
			const [providerResult, policyResult, domainResult, auditResult] = await Promise.all([
				queryClient.fetchQuery(providerOptions),
				queryClient.fetchQuery(policyOptions),
				queryClient.fetchQuery(domainOptions),
				queryClient.fetchQuery(auditOptions)
			]);
			if (sequence !== loadSequence || targetOrganizationID !== organizationID || !active) return;
			if (!hasLocalDrafts) {
				applyLoadedConfiguration(
					targetOrganizationID,
					providerResult,
					policyResult,
					domainResult,
					auditResult
				);
			}
		} catch (cause) {
			if (sequence !== loadSequence || targetOrganizationID !== organizationID || !active) return;
			if (cause instanceof OpenPostQueryError && (cause.status === 401 || cause.status === 403)) {
				queryClient.removeQueries({
					queryKey: organizationQueryKeys.detailRoot(targetOrganizationID)
				});
				providers = [];
				domains = [];
				auditEvents = [];
				policy = null;
			}
			error = toUserMessage(cause, m.settings_sso_load_failed());
		} finally {
			if (sequence === loadSequence) loading = false;
		}
	}

	function mutationIsCurrent(sequence: number, targetOrganizationID: string) {
		return sequence === mutationSequence && active && organizationID === targetOrganizationID;
	}

	async function refreshOrganizationQueries(
		targetOrganizationID: string,
		actorID: string,
		sequence: number
	) {
		if (!actorID || get(auth).user?.id !== actorID) return;
		await invalidateOrganizationIdentityDependencies(queryClient, targetOrganizationID);
		if (get(auth).user?.id !== actorID) return;
		if (!mutationIsCurrent(sequence, targetOrganizationID)) return;
		loadedKey = '';
		await load(targetOrganizationID);
	}

	async function refreshWorkspaceAccess(
		targetOrganizationID: string,
		actorID: string,
		sequence: number
	) {
		if (
			!actorID ||
			get(auth).user?.id !== actorID ||
			!workspaceCtx.workspaces.some(
				(workspace) => workspace.organization_id === targetOrganizationID
			)
		)
			return;
		try {
			const preferredWorkspaceID = workspaceCtx.currentWorkspace?.id;
			const projection = auth.captureUserProjection(actorID);
			if (!projection) return;
			const bootstrap = await workspaceCtx.loadWorkspaces(preferredWorkspaceID);
			if (get(auth).user?.id !== actorID) return;
			if (!auth.projectBootstrap(bootstrap, projection)) return;
		} catch (cause) {
			if (mutationIsCurrent(sequence, targetOrganizationID)) {
				error = toUserMessage(cause, m.settings_sso_load_failed());
			}
		}
	}

	function resetProviderForm() {
		providerID = blankProviderForm.providerID;
		providerName = blankProviderForm.providerName;
		issuer = blankProviderForm.issuer;
		clientID = blankProviderForm.clientID;
		clientSecret = blankProviderForm.clientSecret;
		scopes = blankProviderForm.scopes;
		emailClaim = blankProviderForm.emailClaim;
		nameClaim = blankProviderForm.nameClaim;
		pictureClaim = blankProviderForm.pictureClaim;
		useUserInfo = blankProviderForm.useUserInfo;
		requireVerifiedEmail = blankProviderForm.requireVerifiedEmail;
		jitEnabled = blankProviderForm.jitEnabled;
		providerActive = blankProviderForm.providerActive;
		savedProviderSnapshot = '';
	}

	function providerFormSnapshot() {
		return JSON.stringify({
			providerID,
			providerName,
			issuer,
			clientID,
			clientSecret,
			scopes,
			emailClaim,
			nameClaim,
			pictureClaim,
			useUserInfo,
			requireVerifiedEmail,
			jitEnabled,
			providerActive
		});
	}

	function editProvider(provider: Provider) {
		providerID = provider.id;
		providerName = provider.name;
		issuer = provider.issuer;
		clientID = provider.client_id;
		clientSecret = '';
		scopes = (provider.scopes ?? []).join(' ');
		emailClaim = provider.email_claim;
		nameClaim = provider.name_claim;
		pictureClaim = provider.picture_claim;
		useUserInfo = provider.use_userinfo;
		requireVerifiedEmail = provider.require_verified_email;
		jitEnabled = provider.jit_enabled;
		providerActive = provider.is_active;
		savedProviderSnapshot = providerFormSnapshot();
	}

	async function saveProvider(event: SubmitEvent) {
		event.preventDefault();
		providerTouched = true;
		if (providerError) return;
		const targetOrganizationID = organizationID;
		const sequence = ++mutationSequence;
		const actorID = get(auth).user?.id ?? '';
		const submittedSnapshot = providerFormSnapshot();
		const body = {
			id: providerID || undefined,
			name: providerName.trim(),
			issuer: issuer.trim(),
			client_id: clientID.trim(),
			client_secret: clientSecret.trim() || undefined,
			scopes: scopes.split(/\s+/).filter(Boolean),
			email_claim: emailClaim.trim() || 'email',
			name_claim: nameClaim.trim() || 'name',
			picture_claim: pictureClaim.trim() || 'picture',
			use_userinfo: useUserInfo,
			require_verified_email: requireVerifiedEmail,
			jit_enabled: jitEnabled,
			is_active: providerActive
		};
		busy = 'provider';
		error = '';
		notice = '';
		try {
			const { error: saveError } = await client.POST(
				'/organizations/{organization_id}/identity-providers',
				{
					params: { path: { organization_id: targetOrganizationID } },
					body
				}
			);
			if (saveError) throw new Error(m.settings_sso_provider_save_failed(), { cause: saveError });
			if (
				mutationIsCurrent(sequence, targetOrganizationID) &&
				providerFormSnapshot() === submittedSnapshot
			) {
				notice = m.settings_sso_provider_saved();
				resetProviderForm();
			}
			await refreshOrganizationQueries(targetOrganizationID, actorID, sequence);
			await refreshWorkspaceAccess(targetOrganizationID, actorID, sequence);
		} catch (cause) {
			if (mutationIsCurrent(sequence, targetOrganizationID)) {
				error = toUserMessage(cause, m.settings_sso_provider_save_failed());
			}
		} finally {
			if (mutationIsCurrent(sequence, targetOrganizationID)) busy = '';
		}
	}

	async function setProviderActive(provider: Provider) {
		const targetOrganizationID = organizationID;
		const sequence = ++mutationSequence;
		const actorID = get(auth).user?.id ?? '';
		busy = `provider-${provider.id}`;
		error = '';
		try {
			const { error: updateError } = await client.PATCH(
				'/organizations/{organization_id}/identity-providers/{provider_id}',
				{
					params: {
						path: {
							organization_id: targetOrganizationID,
							provider_id: provider.id
						}
					},
					body: { active: !provider.is_active }
				}
			);
			if (updateError)
				throw new Error(m.settings_sso_provider_save_failed(), { cause: updateError });
			await refreshOrganizationQueries(targetOrganizationID, actorID, sequence);
			await refreshWorkspaceAccess(targetOrganizationID, actorID, sequence);
		} catch (cause) {
			if (mutationIsCurrent(sequence, targetOrganizationID)) {
				error = toUserMessage(cause, m.settings_sso_provider_save_failed());
			}
		} finally {
			if (mutationIsCurrent(sequence, targetOrganizationID)) busy = '';
		}
	}

	function toggleAcceptedProvider(providerIDToToggle: string) {
		acceptedProviderIDs = acceptedProviderIDs.includes(providerIDToToggle)
			? acceptedProviderIDs.filter((id) => id !== providerIDToToggle)
			: [...acceptedProviderIDs, providerIDToToggle];
	}

	async function savePolicy(event: SubmitEvent) {
		event.preventDefault();
		const targetOrganizationID = organizationID;
		const sequence = ++mutationSequence;
		const actorID = get(auth).user?.id ?? '';
		const submittedSnapshot = policySnapshot;
		const body = {
			mode: policyMode,
			provider_ids: [...acceptedProviderIDs],
			assurance_max_age_seconds: assuranceHours * 3600,
			password_login_allowed: passwordLoginAllowed,
			api_token_mode: apiTokenMode,
			max_token_lifetime_seconds: maxTokenDays * 86400,
			require_token_reauth: requireTokenReauth
		};
		busy = 'policy';
		error = '';
		notice = '';
		try {
			const { error: saveError } = await client.PUT('/organizations/{organization_id}/sso-policy', {
				params: { path: { organization_id: targetOrganizationID } },
				body
			});
			if (saveError) throw new Error(m.settings_sso_policy_save_failed(), { cause: saveError });
			if (mutationIsCurrent(sequence, targetOrganizationID)) {
				notice = m.settings_sso_policy_saved();
				if (policySnapshot === submittedSnapshot) {
					savedPolicySnapshot = submittedSnapshot;
					savedPolicyValues = currentPolicyValues();
				}
			}
			if (!actorID || get(auth).user?.id !== actorID) return;
			const auditOptions = organizationIdentityAuditQueryOptions(
				organizationQueryAPI,
				targetOrganizationID,
				20
			);
			await Promise.all([
				invalidateOrganizationIdentityDependencies(queryClient, targetOrganizationID),
				queryClient.invalidateQueries({
					queryKey: authQueryKeys.security(),
					exact: true
				})
			]);
			if (get(auth).user?.id !== actorID) return;
			await refreshWorkspaceAccess(targetOrganizationID, actorID, sequence);
			if (get(auth).user?.id !== actorID) return;
			const refreshedAudit = await queryClient.fetchQuery(auditOptions);
			if (mutationIsCurrent(sequence, targetOrganizationID)) auditEvents = refreshedAudit;
		} catch (cause) {
			if (mutationIsCurrent(sequence, targetOrganizationID)) {
				error = toUserMessage(cause, m.settings_sso_policy_save_failed());
			}
		} finally {
			if (mutationIsCurrent(sequence, targetOrganizationID)) busy = '';
		}
	}

	async function createDomain(event: SubmitEvent) {
		event.preventDefault();
		domainTouched = true;
		if (domainError || providers.length === 0) return;
		const targetOrganizationID = organizationID;
		const sequence = ++mutationSequence;
		const actorID = get(auth).user?.id ?? '';
		const submittedDomainName = domainName.trim();
		const submittedProviderID = domainProviderID;
		busy = 'domain';
		error = '';
		notice = '';
		try {
			const { data, error: createError } = await client.POST(
				'/organizations/{organization_id}/sso-domains',
				{
					params: { path: { organization_id: targetOrganizationID } },
					body: {
						provider_id: submittedProviderID,
						domain: submittedDomainName
					}
				}
			);
			if (createError || !data) {
				throw new Error(m.settings_sso_domain_create_failed(), { cause: createError });
			}
			if (mutationIsCurrent(sequence, targetOrganizationID)) {
				pendingDNS = { name: data.dns_name, value: data.dns_value };
				if (domainName.trim() === submittedDomainName) domainName = '';
			}
			await refreshOrganizationQueries(targetOrganizationID, actorID, sequence);
		} catch (cause) {
			if (mutationIsCurrent(sequence, targetOrganizationID)) {
				error = toUserMessage(cause, m.settings_sso_domain_create_failed());
			}
		} finally {
			if (mutationIsCurrent(sequence, targetOrganizationID)) busy = '';
		}
	}

	async function verifyDomain(domain: Domain) {
		const targetOrganizationID = organizationID;
		const sequence = ++mutationSequence;
		const actorID = get(auth).user?.id ?? '';
		busy = `domain-${domain.id}`;
		error = '';
		try {
			const { error: verifyError } = await client.POST(
				'/organizations/{organization_id}/sso-domains/{domain_id}/verify',
				{
					params: {
						path: {
							organization_id: targetOrganizationID,
							domain_id: domain.id
						}
					}
				}
			);
			if (verifyError)
				throw new Error(m.settings_sso_domain_verify_failed(), { cause: verifyError });
			if (mutationIsCurrent(sequence, targetOrganizationID)) {
				notice = m.settings_sso_domain_verified();
			}
			await refreshOrganizationQueries(targetOrganizationID, actorID, sequence);
		} catch (cause) {
			if (mutationIsCurrent(sequence, targetOrganizationID)) {
				error = toUserMessage(cause, m.settings_sso_domain_verify_failed());
			}
		} finally {
			if (mutationIsCurrent(sequence, targetOrganizationID)) busy = '';
		}
	}
</script>

{#if (loading || !error) && (loadedKey !== organizationID || !policy)}
	<PageLoading layout="settings" label={m.common_loading()} items={6} />
{:else if loadedKey !== organizationID || !policy}
	<InlineNotice tone="error" message={error}>
		{#snippet actions()}
			<Button variant="outline" size="sm" onclick={() => void load(organizationID)}>
				{m.common_retry()}
			</Button>
		{/snippet}
	</InlineNotice>
{:else}
	<div class="space-y-10">
		{#if error}
			<InlineNotice tone={policy ? 'warning' : 'error'} message={error}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => void load(organizationID)}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if notice}
			<InlineNotice tone="success" message={notice} />
		{/if}

		<section>
			<SectionHeader
				title={m.settings_sso_providers()}
				description={m.settings_sso_providers_description()}
				class="mb-4"
			/>
			<div class="mb-5 space-y-3">
				{#each providers as provider (provider.id)}
					<div class="flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center">
						<div class="min-w-0 flex-1">
							<p class="font-medium">{provider.name}</p>
							<p class="truncate text-sm text-muted-foreground">
								{provider.issuer}
							</p>
							<dl class="mt-2 space-y-1 text-xs text-muted-foreground">
								<div>
									<dt class="font-medium text-foreground">
										{m.settings_sso_callback_url()}
									</dt>
									<dd class="break-all">{provider.callback_url}</dd>
								</div>
								<div>
									<dt class="font-medium text-foreground">
										{m.settings_sso_backchannel_url()}
									</dt>
									<dd class="break-all">{provider.backchannel_logout_url}</dd>
								</div>
							</dl>
							<p class="mt-1 text-xs text-muted-foreground">
								{provider.health_status}
								{#if provider.health_message}
									· {provider.health_message}{/if}
							</p>
						</div>
						<div class="flex gap-2">
							<Button
								type="button"
								size="sm"
								variant="outline"
								onclick={() => editProvider(provider)}
							>
								{m.common_edit()}
							</Button>
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={busy === `provider-${provider.id}`}
								onclick={() => void setProviderActive(provider)}
							>
								{provider.is_active ? m.common_disable() : m.common_enable()}
							</Button>
						</div>
					</div>
				{:else}
					<p class="rounded-xl border bg-muted/20 p-4 text-sm text-muted-foreground">
						{m.settings_sso_no_providers()}
					</p>
				{/each}
			</div>

			<form onsubmit={saveProvider} novalidate class="space-y-4 rounded-xl border p-4 sm:p-5">
				<div class="flex items-center justify-between gap-3">
					<h3 class="font-semibold">
						{providerID ? m.settings_sso_edit_provider() : m.settings_sso_add_provider()}
					</h3>
					{#if providerID}
						<Button type="button" variant="ghost" size="sm" onclick={resetProviderForm}>
							{m.common_cancel()}
						</Button>
					{/if}
				</div>
				<div class="grid gap-4 sm:grid-cols-2">
					<div class="space-y-2">
						<Label for="sso-provider-name">{m.settings_sso_provider_name()}</Label>
						<Input id="sso-provider-name" bind:value={providerName} />
					</div>
					<div class="space-y-2">
						<Label for="sso-issuer">{m.settings_sso_issuer()}</Label>
						<Input
							id="sso-issuer"
							type="url"
							bind:value={issuer}
							placeholder="https://login.example.com"
						/>
					</div>
					<div class="space-y-2">
						<Label for="sso-client-id">{m.settings_sso_client_id()}</Label>
						<Input id="sso-client-id" bind:value={clientID} />
					</div>
					<div class="space-y-2">
						<Label for="sso-client-secret">{m.settings_sso_client_secret()}</Label>
						<Input
							id="sso-client-secret"
							type="password"
							bind:value={clientSecret}
							placeholder={providerID ? m.settings_sso_secret_unchanged() : ''}
							autocomplete="new-password"
						/>
					</div>
					<div class="space-y-2 sm:col-span-2">
						<Label for="sso-scopes">{m.settings_sso_scopes()}</Label>
						<Input id="sso-scopes" bind:value={scopes} />
					</div>
					<div class="space-y-2">
						<Label for="sso-email-claim">{m.settings_sso_email_claim()}</Label>
						<Input id="sso-email-claim" bind:value={emailClaim} />
					</div>
					<div class="space-y-2">
						<Label for="sso-name-claim">{m.settings_sso_name_claim()}</Label>
						<Input id="sso-name-claim" bind:value={nameClaim} />
					</div>
					<div class="space-y-2">
						<Label for="sso-picture-claim">{m.settings_sso_picture_claim()}</Label>
						<Input id="sso-picture-claim" bind:value={pictureClaim} />
					</div>
				</div>
				<div class="grid gap-3 sm:grid-cols-3">
					<label
						class="flex min-h-11 items-center gap-2 rounded-md border bg-background px-3 text-sm"
					>
						<Checkbox
							checked={jitEnabled}
							onCheckedChange={(value) => (jitEnabled = value === true)}
						/>
						{m.settings_sso_jit()}
					</label>
					<label
						class="flex min-h-11 items-center gap-2 rounded-md border bg-background px-3 text-sm"
					>
						<Checkbox
							checked={requireVerifiedEmail}
							onCheckedChange={(value) => (requireVerifiedEmail = value === true)}
						/>
						{m.settings_sso_verified_email()}
					</label>
					<label
						class="flex min-h-11 items-center gap-2 rounded-md border bg-background px-3 text-sm"
					>
						<Checkbox
							checked={useUserInfo}
							onCheckedChange={(value) => (useUserInfo = value === true)}
						/>
						{m.settings_sso_userinfo()}
					</label>
				</div>
				<FieldFeedback id="sso-provider-error" error={providerError} touched={providerTouched} />
				<Button
					type="submit"
					variant="outline"
					disabled={busy === 'provider'}
					aria-describedby="sso-provider-error"
					class="gap-2"
				>
					{#if busy === 'provider'}<ProtectedIcon
							icon="loading"
							class="size-4 animate-spin motion-reduce:animate-none"
						/>{/if}
					{providerID ? m.settings_sso_save_provider() : m.settings_sso_add_provider()}
				</Button>
			</form>
		</section>

		<section>
			<SectionHeader
				title={m.settings_sso_policy()}
				description={m.settings_sso_policy_description()}
				class="mb-4"
			/>
			<form onsubmit={savePolicy} novalidate class="space-y-5">
				<div class="grid gap-4 sm:grid-cols-2">
					<div class="space-y-2">
						<Label for="sso-mode">{m.settings_sso_mode()}</Label>
						<AppSelect
							id="sso-mode"
							value={policyMode}
							options={[
								{ value: 'disabled', label: m.settings_sso_mode_disabled() },
								{ value: 'optional', label: m.settings_sso_mode_optional() },
								{ value: 'required', label: m.settings_sso_mode_required() }
							]}
							class="w-full"
							ariaLabel={m.settings_sso_mode()}
							onValueChange={(value) => (policyMode = value as typeof policyMode)}
						/>
					</div>
					<div class="space-y-2">
						<Label for="sso-token-mode">{m.settings_sso_token_mode()}</Label>
						<AppSelect
							id="sso-token-mode"
							value={apiTokenMode}
							options={[
								{ value: 'scoped', label: m.settings_sso_tokens_scoped() },
								{ value: 'deny', label: m.settings_sso_tokens_deny() }
							]}
							class="w-full"
							ariaLabel={m.settings_sso_token_mode()}
							onValueChange={(value) => (apiTokenMode = value as typeof apiTokenMode)}
						/>
					</div>
					<div class="space-y-2">
						<Label for="sso-assurance-hours">{m.settings_sso_assurance_hours()}</Label>
						<Input
							id="sso-assurance-hours"
							type="number"
							min="1"
							max="720"
							bind:value={assuranceHours}
						/>
					</div>
					<div class="space-y-2">
						<Label for="sso-token-days">{m.settings_sso_token_days()}</Label>
						<Input id="sso-token-days" type="number" min="1" max="365" bind:value={maxTokenDays} />
					</div>
				</div>
				<fieldset class="space-y-2">
					<legend class="text-sm font-medium">{m.settings_sso_accepted_providers()}</legend>
					{#if providers.length === 0}
						<p class="text-sm text-muted-foreground">{m.settings_sso_no_providers()}</p>
					{/if}
					<div class="grid gap-2 sm:grid-cols-2">
						{#each providers as provider (provider.id)}
							<label class="flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm">
								<Checkbox
									checked={acceptedProviderIDs.includes(provider.id)}
									onCheckedChange={() => toggleAcceptedProvider(provider.id)}
								/>
								{provider.name}
							</label>
						{/each}
					</div>
				</fieldset>
				<div class="grid gap-3 sm:grid-cols-2">
					<label class="flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm">
						<Checkbox
							checked={passwordLoginAllowed}
							onCheckedChange={(value) => (passwordLoginAllowed = value === true)}
						/>
						{m.settings_sso_password_allowed()}
					</label>
					<label class="flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm">
						<Checkbox
							checked={requireTokenReauth}
							onCheckedChange={(value) => (requireTokenReauth = value === true)}
						/>
						{m.settings_sso_token_reauth()}
					</label>
				</div>
				{#if policyMode === 'required'}
					<InlineNotice tone="warning" message={m.settings_sso_required_warning()} />
				{/if}
				<SettingsSaveBar
					type="submit"
					dirty={policyDirty}
					saving={busy === 'policy'}
					onDiscard={discardPolicy}
				/>
			</form>
		</section>

		<section>
			<SectionHeader
				title={m.settings_sso_domains()}
				description={m.settings_sso_domains_description()}
				class="mb-4"
			/>
			<form
				onsubmit={createDomain}
				novalidate
				class="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-start"
			>
				<div class="space-y-2">
					<Label for="sso-domain">{m.settings_sso_domain()}</Label>
					<Input
						id="sso-domain"
						bind:value={domainName}
						placeholder="example.com"
						aria-describedby="sso-domain-error"
						aria-invalid={domainTouched && domainError ? true : undefined}
					/>
					<FieldFeedback id="sso-domain-error" error={domainError} touched={domainTouched} />
				</div>
				<div class="space-y-2">
					<Label for="sso-domain-provider">{m.settings_sso_provider()}</Label>
					<AppSelect
						id="sso-domain-provider"
						bind:value={domainProviderID}
						options={providers.map((provider) => ({
							value: provider.id,
							label: provider.name
						}))}
						class="w-full"
						ariaLabel={m.settings_sso_provider()}
						placeholder={m.settings_sso_choose_provider()}
						disabled={providers.length === 0}
					/>
				</div>
				<div class="sm:pt-7">
					<Button
						type="submit"
						variant="outline"
						disabled={busy === 'domain' || providers.length === 0}
					>
						{m.settings_sso_add_domain()}
					</Button>
				</div>
				{#if providers.length === 0}
					<p class="text-xs text-muted-foreground sm:col-span-3">
						{m.settings_sso_domain_needs_provider()}
					</p>
				{/if}
			</form>
			{#if pendingDNS}
				<div class="mt-4 rounded-xl border bg-muted/20 p-4 text-sm">
					<p class="font-medium">{m.settings_sso_dns_instruction()}</p>
					<dl class="mt-2 grid gap-2 break-all">
						<div>
							<dt class="text-muted-foreground">{m.settings_sso_dns_name()}</dt>
							<dd>{pendingDNS.name}</dd>
						</div>
						<div>
							<dt class="text-muted-foreground">
								{m.settings_sso_dns_value()}
							</dt>
							<dd>{pendingDNS.value}</dd>
						</div>
					</dl>
				</div>
			{/if}
			<div class="mt-4 space-y-2">
				{#each domains as domain (domain.id)}
					<div class="flex items-center justify-between gap-3 rounded-md border px-3 py-3">
						<div>
							<p class="text-sm font-medium">{domain.domain}</p>
							<p class="text-xs text-muted-foreground">
								{domain.verified_at ? m.settings_sso_verified() : m.settings_sso_unverified()}
							</p>
						</div>
						{#if !domain.verified_at}
							<Button
								type="button"
								size="sm"
								variant="outline"
								onclick={() => void verifyDomain(domain)}
								disabled={busy === `domain-${domain.id}`}
							>
								{m.settings_sso_verify()}
							</Button>
						{/if}
					</div>
				{/each}
			</div>
		</section>

		<section>
			<SectionHeader
				title={m.settings_sso_audit()}
				description={m.settings_sso_audit_description()}
				class="mb-4"
			/>
			<div class="divide-y rounded-xl border">
				{#each auditEvents as event (event.id)}
					<div class="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
						<div>
							<p class="text-sm font-medium">{event.action}</p>
							{#if event.detail}<p class="text-xs text-muted-foreground">
									{event.detail}
								</p>{/if}
						</div>
						<time class="text-xs text-muted-foreground" datetime={event.created_at}>
							{new Date(event.created_at).toLocaleString()}
						</time>
					</div>
				{:else}
					<p class="p-4 text-sm text-muted-foreground">
						{m.settings_sso_no_audit()}
					</p>
				{/each}
			</div>
		</section>
	</div>
{/if}
