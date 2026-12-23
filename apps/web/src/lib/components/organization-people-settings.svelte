<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		oidcIdentitiesQueryOptions,
		organizationQueryKeys,
		organizationTeamQueryOptions,
		securityStatusQueryOptions
	} from '@openpost/query-catalog';
	import type { components } from '#lib/api/types.js';
	import { client } from '#lib/api/client.ts';
	import { acquireReauthGrant } from '#lib/auth/reauth.ts';
	import AppSelect, { type AppSelectOption } from '#lib/components/app-select.svelte';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { authQueryAPI } from '#lib/query/auth.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { organizationQueryAPI } from '#lib/query/organizations.ts';
	import { auth, type AuthIdentityToken } from '#lib/stores/auth.ts';
	import { showToast } from '#lib/toast.ts';

	type Member = components['schemas']['OrganizationMemberResponse'];
	type Security = components['schemas']['SecurityStatusOutputBody'];
	type Identity = components['schemas']['OIDCIdentitySummary'];
	type AssignableRole = 'admin' | 'member';
	interface PendingChange {
		member: Member;
		role: AssignableRole;
	}
	interface Props {
		organizationID: string;
		currentUserID: string;
		active: boolean;
	}
	let { organizationID, currentUserID, active }: Props = $props();

	let members = $state.raw<Member[]>([]);
	let security = $state.raw<Security | null>(null);
	let identities = $state.raw<Identity[]>([]);
	let loadedOrganizationID = $state('');
	let loading = $state(false);
	let loadError = $state('');
	let actionError = $state('');
	let busy = $state(false);
	let pending = $state.raw<PendingChange | null>(null);
	let password = $state('');
	let loadGeneration = 0;
	let mutationSequence = 0;

	const roleLabels = {
		owner: m.settings_org_people_role_owner(),
		admin: m.settings_role_admin(),
		member: m.settings_org_people_role_member()
	} satisfies Record<Member['role'], string>;
	const roleOptions: AppSelectOption[] = [
		{ value: 'admin', label: roleLabels.admin },
		{ value: 'member', label: roleLabels.member }
	];
	const isOwner = $derived(
		members.some((member) => member.user_id === currentUserID && member.role === 'owner')
	);
	const passwordUsable = $derived(security?.user.password_usable ?? false);
	const passkeyAvailable = $derived((security?.passkeys?.length ?? 0) > 0);
	const providerID = $derived(identities.find((identity) => identity.active)?.provider_id ?? '');

	$effect(() => {
		if (active && organizationID && organizationID !== loadedOrganizationID) {
			loadedOrganizationID = organizationID;
			void load();
		}
	});
	onDestroy(() => {
		loadGeneration += 1;
		mutationSequence += 1;
	});

	async function load() {
		const targetOrganizationID = organizationID;
		const generation = ++loadGeneration;
		const teamOptions = organizationTeamQueryOptions(organizationQueryAPI, targetOrganizationID);
		const cached = queryClient.getQueryData<{ members?: Member[] | null }>(teamOptions.queryKey);
		members = cached?.members ?? [];
		pending = null;
		// A change still in flight belongs to the previous Organization; its
		// completion is ignored, so release the controls here.
		busy = false;
		loadError = '';
		actionError = '';
		loading = cached === undefined;
		try {
			const team = await queryClient.fetchQuery(teamOptions);
			if (generation !== loadGeneration) return;
			members = team.members ?? [];
			if (members.some((member) => member.user_id === currentUserID && member.role === 'owner')) {
				const [securityResult, identityResult] = await Promise.all([
					queryClient.fetchQuery(securityStatusQueryOptions(authQueryAPI)),
					queryClient.fetchQuery(oidcIdentitiesQueryOptions(authQueryAPI))
				]);
				if (generation !== loadGeneration) return;
				security = securityResult;
				identities = identityResult;
			}
		} catch (cause) {
			if (generation === loadGeneration) {
				loadError = toUserMessage(cause, m.load_failed_organization_team());
			}
		} finally {
			if (generation === loadGeneration) loading = false;
		}
	}

	function retry() {
		loadedOrganizationID = '';
	}

	function requestChange(member: Member, role: string) {
		if (role !== 'admin' && role !== 'member') return;
		actionError = '';
		password = '';
		pending = role === member.role ? null : { member, role };
	}

	function actorIsCurrent(identity: AuthIdentityToken) {
		return auth.isIdentityCurrent(identity);
	}

	async function confirmChange() {
		const change = pending;
		if (!change) return;
		const identity = auth.captureIdentity();
		if (!identity || identity.userID !== currentUserID) return;
		const targetOrganizationID = organizationID;
		const sequence = ++mutationSequence;
		const mutationIsCurrent = () =>
			sequence === mutationSequence &&
			active &&
			organizationID === targetOrganizationID &&
			actorIsCurrent(identity);
		busy = true;
		actionError = '';
		try {
			const grant = await acquireReauthGrant('organization.member.role.change', {
				password: passwordUsable ? password : '',
				hasPasskey: passkeyAvailable,
				providerID,
				isCurrent: mutationIsCurrent
			});
			if (grant === null || !mutationIsCurrent()) return;
			const result = await client.PATCH('/organizations/{id}/members/{user_id}', {
				params: { path: { id: targetOrganizationID, user_id: change.member.user_id } },
				body: { role: change.role, reauth_grant: grant }
			});
			if (result.error || !result.data) {
				throw new Error(result.error?.detail || m.settings_org_people_change_failed());
			}
			if (!actorIsCurrent(identity)) return;
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: organizationQueryKeys.team(targetOrganizationID)
				}),
				queryClient.invalidateQueries({
					queryKey: organizationQueryKeys.auditRoot(targetOrganizationID)
				})
			]);
			if (!mutationIsCurrent()) return;
			const updatedRole = result.data.role;
			members = members.map((member) =>
				member.user_id === change.member.user_id ? { ...member, role: updatedRole } : member
			);
			pending = null;
			password = '';
			showToast(m.settings_org_people_role_changed(), 'success');
		} catch (cause) {
			if (mutationIsCurrent()) {
				actionError = toUserMessage(cause, m.settings_org_people_change_failed());
			}
		} finally {
			if (mutationIsCurrent()) busy = false;
		}
	}
</script>

{#if loading}
	<PageLoading layout="settings" variant="cards" label={m.common_loading()} items={2} />
{:else}
	<div class="space-y-6">
		<p class="max-w-2xl text-sm text-muted-foreground">{m.settings_org_people_admin_help()}</p>
		{#if loadError}
			<InlineNotice tone={members.length > 0 ? 'warning' : 'error'} message={loadError}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={retry}>{m.common_retry()}</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if members.length > 0}
			{#if !isOwner}
				<p class="text-sm text-muted-foreground">{m.settings_org_people_owner_only()}</p>
			{/if}
			<section aria-labelledby="organization-people-heading" class="min-w-0">
				<h2 id="organization-people-heading" class="mb-2 text-sm font-semibold">
					{m.settings_members()}
				</h2>
				<ul class="divide-y border-y">
					{#each members as member (member.user_id)}
						<li class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-3">
							<div class="min-w-0 flex-[1_1_14rem]">
								<p class="flex min-w-0 items-center gap-1.5 text-sm font-medium">
									<span class="truncate">{member.display_name || member.email}</span>
									{#if member.user_id === currentUserID}
										<span class="shrink-0 font-normal text-muted-foreground"
											>{m.settings_member_you()}</span
										>
									{/if}
								</p>
								{#if member.display_name}
									<p class="truncate text-xs text-muted-foreground">{member.email}</p>
								{/if}
							</div>
							<div class="flex min-w-0 items-center gap-2 sm:ms-auto">
								{#if isOwner && member.role !== 'owner'}
									<AppSelect
										value={pending?.member.user_id === member.user_id ? pending.role : member.role}
										options={roleOptions}
										ariaLabel={m.settings_member_role_for({ email: member.email })}
										disabled={busy}
										class="w-36"
										onValueChange={(role) => requestChange(member, role)}
									/>
								{:else}
									<span class="text-sm text-muted-foreground">{roleLabels[member.role]}</span>
								{/if}
							</div>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
		{#if pending}
			<form
				class="max-w-md space-y-4"
				novalidate
				onsubmit={(event) => {
					event.preventDefault();
					void confirmChange();
				}}
			>
				<p class="text-sm">
					{m.settings_org_people_confirm({
						name: pending.member.display_name || pending.member.email,
						role: roleLabels[pending.role]
					})}
				</p>
				{#if passwordUsable}
					<FormField id="organization-people-password" label={m.settings_current_password()}>
						{#snippet children({ id, describedBy, invalid })}
							<Input
								{id}
								type="password"
								bind:value={password}
								autocomplete="current-password"
								aria-describedby={describedBy}
								aria-invalid={invalid}
							/>
						{/snippet}
					</FormField>
				{/if}
				{#if actionError}
					<InlineNotice tone="error" message={actionError} />
				{/if}
				<div class="flex flex-wrap items-center gap-3">
					<Button type="submit" disabled={busy || (passwordUsable && !password)}>
						{busy ? m.common_saving() : m.settings_org_people_confirm_action()}
					</Button>
					<Button
						type="button"
						variant="outline"
						disabled={busy}
						onclick={() => {
							pending = null;
							password = '';
							actionError = '';
						}}>{m.common_cancel()}</Button
					>
				</div>
			</form>
		{/if}
	</div>
{/if}
