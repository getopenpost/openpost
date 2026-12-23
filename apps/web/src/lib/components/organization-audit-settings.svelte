<script lang="ts">
	import { onDestroy } from 'svelte';
	import { client } from '#lib/api/client.ts';
	import {
		instanceAuditQueryOptions,
		OpenPostQueryError,
		organizationAuditQueryOptions,
		organizationQueryKeys,
		organizationsQueryOptions,
		organizationTeamQueryOptions,
		type InstanceAuditPage,
		type OrganizationAuditPage
	} from '@openpost/query-catalog';
	import { createQuery } from '@tanstack/svelte-query';
	import { organizationQueryAPI } from '#lib/query/organizations.ts';
	import { queryClient } from '#lib/query/client.ts';
	import type { components, operations } from '#lib/api/types.js';
	import AppSelect from '#lib/components/app-select.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Badge } from '@openpost/ui/components/badge';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Popover from '@openpost/ui/components/popover';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { auth } from '#lib/stores/auth.ts';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';

	type AuditEvent = components['schemas']['AuditEvent'];
	type Organization = components['schemas']['OrganizationResponse'];
	type AuditQuery = NonNullable<
		operations['list-organization-audit-events']['parameters']['query']
	>;
	type InstanceAuditQuery = NonNullable<
		operations['list-instance-audit-events']['parameters']['query']
	>;
	type ResourceType = AuditQuery['resource_type'];
	type AuditResult = AuditQuery['result'];

	interface Props {
		organizationID: string;
		active?: boolean;
		instanceWide?: boolean;
	}
	let { organizationID, active = false, instanceWide = false }: Props = $props();
	let organizations = $state.raw<Organization[]>([]);
	let organizationsLoaded = $state(false);
	let organizationsLoading = $state(false);
	let selectedOrganizationID = $state('');
	let instanceOrganizationID = $state('');
	let items = $state.raw<AuditEvent[]>([]);
	let itemsReady = $state(false);
	let nextCursor = $state('');
	let loading = $state(false);
	let loadingMore = $state(false);
	let exporting = $state<'json' | 'csv' | ''>('');
	let error = $state('');
	let ownerRequired = $state(false);
	let action = $state('');
	let actorUserID = $state('');
	let resourceType = $state<ResourceType | ''>('');
	let resultFilter = $state<AuditResult | ''>('');
	let workspaceID = $state('');
	let from = $state('');
	let before = $state('');
	let loadedScopeKey = $state('');
	let requestSequence = 0;
	let exportRequestSequence = 0;
	let observedExportContextKey = '';
	let mounted = true;
	const scope = $derived(
		instanceWide
			? {
					key: 'instance',
					testID: 'instance-audit-settings',
					eventsTestID: 'instance-audit-events',
					accessError: m.settings_instance_audit_admin_required(),
					loadError: m.settings_instance_audit_load_failed(),
					exportError: m.settings_instance_audit_export_failed(),
					filenameScope: 'instance'
				}
			: {
					key: selectedOrganizationID,
					testID: 'organization-audit-settings',
					eventsTestID: 'organization-audit-events',
					accessError: m.settings_audit_owner_required(),
					loadError: m.settings_audit_load_failed(),
					exportError: m.settings_audit_export_failed(),
					filenameScope: 'organization'
				}
	);
	const reportAuditInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.audit
	);
	const reportInstanceInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.instanceAudit
	);
	const reportInitialLoad = (pending: boolean) => {
		reportAuditInitialLoad(!instanceWide && pending);
		reportInstanceInitialLoad(instanceWide && pending);
	};
	$effect(() => {
		if (!active || error) {
			reportInitialLoad(false);
			return;
		}
		if (!instanceWide && !organizationsLoaded && organizations.length === 0) {
			reportInitialLoad(true);
			return;
		}
		reportInitialLoad(
			Boolean(scope.key) && (loadedScopeKey !== scope.key || (loading && !itemsReady))
		);
	});

	const resourceOptions = $derived([
		{ value: '', label: m.settings_audit_all_resources() },
		{ value: 'organization', label: m.settings_audit_organization() },
		{ value: 'workspace', label: m.settings_workspace() },
		{
			value: 'workspace_member',
			label: m.settings_audit_resource_workspace_member()
		},
		{
			value: 'workspace_invitation',
			label: m.common_workspace_invitation()
		},
		{
			value: 'organization_ownership_transfer',
			label: m.settings_audit_resource_organization_ownership_transfer()
		},
		{ value: 'provider', label: m.settings_sso_provider() },
		{ value: 'policy', label: m.settings_audit_resource_policy() },
		{ value: 'domain', label: m.settings_audit_resource_domain() },
		{ value: 'session', label: m.settings_audit_resource_session() },
		{ value: 'identity', label: m.settings_audit_resource_identity() },
		{
			value: 'reauthentication',
			label: m.settings_audit_resource_reauthentication()
		},
		{
			value: 'identity_configuration',
			label: m.settings_audit_resource_identity_configuration()
		},
		{
			value: 'impersonation',
			label: m.settings_audit_resource_impersonation()
		},
		{ value: 'billing', label: m.settings_billing() },
		{
			value: 'mcp_tool_call',
			label: m.settings_audit_resource_mcp_tool_call()
		},
		{ value: 'publication', label: m.settings_audit_resource_publication() },
		{
			value: 'publication_authorization',
			label: m.settings_audit_resource_publication_authorization()
		},
		{
			value: 'provider_write',
			label: m.settings_audit_resource_provider_write()
		}
	]);
	const resultOptions = $derived([
		{ value: '', label: m.settings_audit_all_results() },
		{ value: 'succeeded', label: m.settings_audit_result_succeeded() },
		{ value: 'failed', label: m.activity_status_failed() },
		{ value: 'pending', label: m.common_pending() }
	]);
	const organizationOptions = $derived(
		organizations.map((organization) => ({
			value: organization.id,
			label: organization.name
		}))
	);
	const exportContextKey = $derived(
		[
			active ? 'active' : 'inactive',
			instanceWide ? 'instance' : selectedOrganizationID,
			instanceOrganizationID,
			action,
			actorUserID,
			resourceType,
			resultFilter,
			workspaceID,
			from,
			before
		].join('\u0000')
	);

	onDestroy(() => {
		mounted = false;
		requestSequence += 1;
		exportRequestSequence += 1;
	});

	$effect(() => {
		const contextKey = exportContextKey;
		if (!observedExportContextKey) {
			observedExportContextKey = contextKey;
			return;
		}
		if (observedExportContextKey === contextKey) return;
		observedExportContextKey = contextKey;
		exportRequestSequence += 1;
		exporting = '';
	});

	$effect(() => {
		if (!instanceWide && active && !organizationsLoaded && !organizationsLoading)
			void loadOrganizations();
	});

	$effect(() => {
		const target = scope.key;
		if (!active || !target || loadedScopeKey === target) return;
		loadedScopeKey = target;
		items = [];
		itemsReady = false;
		nextCursor = '';
		void loadAudit({ target: instanceWide ? '' : target });
	});

	async function loadOrganizations() {
		const queryOptions = organizationsQueryOptions(organizationQueryAPI);
		const cachedOrganizations = queryClient.getQueryData<Organization[]>(queryOptions.queryKey);
		if (cachedOrganizations !== undefined) applyOrganizations(cachedOrganizations);
		organizationsLoading = cachedOrganizations === undefined;
		try {
			applyOrganizations(await queryClient.fetchQuery(queryOptions));
			return true;
		} catch (cause) {
			if (cause instanceof OpenPostQueryError && (cause.status === 401 || cause.status === 403)) {
				queryClient.removeQueries({
					queryKey: queryOptions.queryKey,
					exact: true
				});
				organizations = [];
				selectedOrganizationID = '';
				ownerRequired = true;
			}
			error = m.settings_audit_load_failed();
			return false;
		} finally {
			organizationsLoading = false;
			organizationsLoaded = true;
		}
	}

	function applyOrganizations(data: Organization[]) {
		organizations = data.filter((organization) => organization.role === 'owner');
		selectedOrganizationID =
			organizations.find((organization) => organization.id === selectedOrganizationID)?.id ??
			organizations.find((organization) => organization.id === organizationID)?.id ??
			organizations[0]?.id ??
			'';
		ownerRequired = organizations.length === 0;
		if (ownerRequired) error = m.settings_audit_owner_required();
	}

	function appendUniqueAuditEvents(current: AuditEvent[], incoming: AuditEvent[]) {
		const existingIDs = new Set(current.map((event) => event.id));
		return [...current, ...incoming.filter((event) => !existingIDs.has(event.id))];
	}

	function filterQuery(cursor = ''): AuditQuery {
		return {
			workspace_id: workspaceID.trim() || undefined,
			actor_user_id: actorUserID.trim() || undefined,
			action: action.trim() || undefined,
			resource_type: resourceType || undefined,
			result: resultFilter || undefined,
			from: from ? new Date(from).toISOString() : undefined,
			before: before ? new Date(before).toISOString() : undefined,
			cursor: cursor || undefined,
			limit: 50
		};
	}
	function instanceFilterQuery(cursor = ''): InstanceAuditQuery {
		return {
			...filterQuery(cursor),
			organization_id: instanceOrganizationID.trim() || undefined
		};
	}

	async function loadAudit(options: { append?: boolean; target?: string } = {}) {
		const append = options.append ?? false;
		const target = options.target ?? selectedOrganizationID;
		if (!instanceWide && !target) return;
		const sequence = ++requestSequence;
		const previousItems = items;
		const cursor = append ? nextCursor : '';
		const queryOptions = instanceWide
			? instanceAuditQueryOptions(organizationQueryAPI, instanceFilterQuery(cursor))
			: organizationAuditQueryOptions(organizationQueryAPI, target, filterQuery(cursor));
		const cachedResult = queryClient.getQueryData<InstanceAuditPage | OrganizationAuditPage>(
			queryOptions.queryKey
		);
		if (cachedResult !== undefined) {
			items = append
				? appendUniqueAuditEvents(previousItems, cachedResult.items ?? [])
				: (cachedResult.items ?? []);
			nextCursor = cachedResult.next_cursor ?? '';
			if (!append) itemsReady = true;
		} else if (!append) {
			itemsReady = false;
		}
		if (append) loadingMore = true;
		else loading = !itemsReady;
		error = '';
		ownerRequired = false;
		try {
			const result = instanceWide
				? await queryClient.fetchQuery(
						instanceAuditQueryOptions(organizationQueryAPI, instanceFilterQuery(cursor))
					)
				: await queryClient.fetchQuery(
						organizationAuditQueryOptions(organizationQueryAPI, target, filterQuery(cursor))
					);
			if (sequence !== requestSequence) return;
			items = append
				? appendUniqueAuditEvents(previousItems, result.items ?? [])
				: (result.items ?? []);
			nextCursor = result.next_cursor ?? '';
			if (!append) itemsReady = true;
		} catch (cause) {
			if (sequence !== requestSequence) return;
			ownerRequired =
				cause instanceof OpenPostQueryError && (cause.status === 401 || cause.status === 403);
			if (ownerRequired) {
				items = [];
				itemsReady = false;
				nextCursor = '';
				queryClient.removeQueries({
					queryKey: instanceWide
						? organizationQueryKeys.instanceAuditRoot()
						: organizationQueryKeys.auditRoot(target)
				});
			}
			error = ownerRequired ? scope.accessError : scope.loadError;
		} finally {
			if (sequence === requestSequence) {
				loading = false;
				loadingMore = false;
			}
		}
	}

	let filtersOpen = $state(false);
	const activeFilterCount = $derived(
		[action, actorUserID, workspaceID, resourceType, resultFilter, from, before].filter(Boolean)
			.length
	);
	const workspaceOptions = $derived([
		{ value: '', label: m.common_all_workspaces() },
		...workspaceCtx.workspaces
			.filter((workspace) => workspace.organization_id === selectedOrganizationID)
			.map((workspace) => ({ value: workspace.id, label: workspace.name }))
	]);

	function applyFilters() {
		filtersOpen = false;
		items = [];
		itemsReady = false;
		nextCursor = '';
		void loadAudit();
	}
	function resetFilters() {
		instanceOrganizationID = '';
		action = '';
		actorUserID = '';
		resourceType = '';
		resultFilter = '';
		workspaceID = '';
		from = '';
		before = '';
		applyFilters();
	}

	async function retryLoad() {
		const organizationsLoadedSuccessfully = instanceWide ? true : await loadOrganizations();
		if (organizationsLoadedSuccessfully && (instanceWide || selectedOrganizationID)) {
			await loadAudit();
		}
	}
	async function exportAudit(format: 'json' | 'csv') {
		if ((!instanceWide && !selectedOrganizationID) || exporting) return;
		const identity = auth.captureIdentity();
		if (!identity) return;
		const requestSequence = ++exportRequestSequence;
		const targetInstanceWide = instanceWide;
		const targetOrganizationID = selectedOrganizationID;
		const targetContextKey = exportContextKey;
		const filenameScope = scope.filenameScope;
		const exportError = scope.exportError;
		const isCurrentRequest = () =>
			mounted &&
			active &&
			requestSequence === exportRequestSequence &&
			auth.isIdentityCurrent(identity) &&
			instanceWide === targetInstanceWide &&
			selectedOrganizationID === targetOrganizationID &&
			exportContextKey === targetContextKey;
		exporting = format;
		error = '';
		try {
			const organizationParams = {
				path: { id: targetOrganizationID },
				query: { ...filterQuery(), limit: undefined, cursor: undefined }
			};
			const instanceParams = {
				query: {
					...instanceFilterQuery(),
					limit: undefined,
					cursor: undefined
				}
			};
			const result = targetInstanceWide
				? format === 'json'
					? await client.GET('/admin/audit-events/export.json', {
							params: instanceParams
						})
					: await client.GET('/admin/audit-events/export.csv', {
							params: instanceParams,
							parseAs: 'text'
						})
				: format === 'json'
					? await client.GET('/organizations/{id}/audit-events/export.json', {
							params: organizationParams
						})
					: await client.GET('/organizations/{id}/audit-events/export.csv', {
							params: organizationParams,
							parseAs: 'text'
						});
			if (!isCurrentRequest()) return;
			if (result.error || result.data === undefined) throw new Error('audit export failed');
			const payload =
				format === 'json' ? JSON.stringify(result.data, null, 2) : String(result.data);
			const mime = format === 'json' ? 'application/json' : 'text/csv';
			const filename = `openpost-${filenameScope}-audit-${new Date().toISOString().slice(0, 10)}.${format}`;
			await saveExport(new Blob([payload], { type: mime }), filename, isCurrentRequest);
			if (!isCurrentRequest()) return;
		} catch {
			if (isCurrentRequest()) error = exportError;
		} finally {
			if (isCurrentRequest()) exporting = '';
		}
	}

	async function saveExport(blob: Blob, filename: string, isCurrentRequest: () => boolean) {
		if (!isCurrentRequest()) return;
		const file = new File([blob], filename, { type: blob.type });
		if (navigator.canShare?.({ files: [file] })) {
			if (!isCurrentRequest()) return;
			await navigator.share({ files: [file], title: filename });
			if (!isCurrentRequest()) return;
			return;
		}
		const href = URL.createObjectURL(blob);
		try {
			if (!isCurrentRequest()) return;
			const link = document.createElement('a');
			link.href = href;
			link.download = filename;
			link.click();
		} finally {
			URL.revokeObjectURL(href);
		}
	}
	function formatDate(value: string) {
		return new Intl.DateTimeFormat(undefined, {
			dateStyle: 'medium',
			timeStyle: 'short'
		}).format(new Date(value));
	}
	function actionLabel(value: string) {
		return value.replaceAll('.', ' · ').replaceAll('_', ' ');
	}
	// Names make the log readable. Without them each event still shows its ids.
	const team = createQuery(
		() => ({
			...organizationTeamQueryOptions(
				organizationQueryAPI,
				instanceWide ? '' : selectedOrganizationID
			),
			enabled: active && !instanceWide && Boolean(selectedOrganizationID)
		}),
		() => queryClient
	);
	const peopleOptions = $derived([
		{ value: '', label: m.accounts_zernio_audience_everyone() },
		...(team.data?.members ?? []).map((member) => ({
			value: member.user_id,
			label: member.display_name || member.email
		}))
	]);
	function personName(id: string | undefined) {
		if (!id) return m.settings_audit_system_actor();
		return peopleOptions.find((person) => person.value === id)?.label ?? id;
	}
	function workspaceName(id: string | undefined) {
		if (!id) return '';
		return workspaceCtx.workspaces.find((workspace) => workspace.id === id)?.name ?? id;
	}
	function resultLabel(value: string) {
		return resultOptions.find((option) => option.value === value)?.label ?? value;
	}
	function changedFieldLabel(event: AuditEvent) {
		return (event.changed_fields ?? [])
			.map((field) =>
				field.previous && field.current
					? `${field.field}: ${field.previous} → ${field.current}`
					: `${field.field}: ${field.current ?? field.previous ?? ''}`
			)
			.join(', ');
	}
</script>

<div class="space-y-6" data-testid={scope.testID}>
	{#if instanceWide}
		<div class="max-w-md space-y-2">
			<Label for="instance-audit-organization">{m.settings_audit_organization()}</Label>
			<Input
				id="instance-audit-organization"
				bind:value={instanceOrganizationID}
				placeholder={m.settings_instance_audit_organization_hint()}
			/>
		</div>
	{:else if organizationOptions.length > 1}
		<div class="max-w-md space-y-2">
			<Label for="audit-organization">{m.settings_audit_organization()}</Label>
			<AppSelect
				id="audit-organization"
				bind:value={selectedOrganizationID}
				options={organizationOptions}
			/>
		</div>
	{/if}

	<div class="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
		{#if !instanceWide}
			<AppSelect
				id="audit-actor"
				class="w-full sm:w-auto sm:max-w-44"
				ariaLabel={m.settings_audit_actor()}
				bind:value={actorUserID}
				options={peopleOptions}
				onValueChange={applyFilters}
			/>
		{/if}
		<AppSelect
			id="audit-resource"
			class="w-full sm:w-auto sm:max-w-44"
			ariaLabel={m.settings_audit_resource()}
			bind:value={resourceType}
			options={resourceOptions}
			onValueChange={applyFilters}
		/>
		<AppSelect
			id="audit-result-filter"
			class="w-full sm:w-auto sm:max-w-44"
			ariaLabel={m.settings_audit_result()}
			bind:value={resultFilter}
			options={resultOptions}
			onValueChange={applyFilters}
		/>
		<Popover.Root bind:open={filtersOpen}>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="outline">
						<ThemeIcon role="filter" class="size-4" />
						{m.settings_audit_filters()}
						{#if activeFilterCount > 0}
							<span class="rounded-full bg-muted px-1.5 text-xs">{activeFilterCount}</span>
						{/if}
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content
				align="start"
				collisionPadding={8}
				class="w-[min(36rem,calc(100vw-1rem))] space-y-4"
			>
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-2">
						<Label for="audit-action">{m.settings_audit_action()}</Label><Input
							id="audit-action"
							bind:value={action}
							placeholder={m.settings_audit_action_placeholder()}
						/>
					</div>
					{#if instanceWide}
						<div class="space-y-2">
							<Label for="audit-actor">{m.settings_audit_actor()}</Label><Input
								id="audit-actor"
								bind:value={actorUserID}
								placeholder={m.settings_audit_actor_hint()}
							/>
						</div>
					{/if}
					{#if !instanceWide}
						<div class="space-y-2">
							<Label for="audit-workspace">{m.settings_audit_workspace()}</Label><AppSelect
								id="audit-workspace"
								bind:value={workspaceID}
								options={workspaceOptions}
							/>
						</div>
					{:else}
						<div class="space-y-2">
							<Label for="audit-workspace">{m.settings_audit_workspace()}</Label><Input
								id="audit-workspace"
								bind:value={workspaceID}
								placeholder={m.settings_audit_workspace_hint()}
							/>
						</div>
					{/if}
					<div class="space-y-2">
						<Label for="audit-from">{m.common_from()}</Label><Input
							id="audit-from"
							type="datetime-local"
							bind:value={from}
						/>
					</div>
					<div class="space-y-2">
						<Label for="audit-before">{m.settings_audit_before()}</Label><Input
							id="audit-before"
							type="datetime-local"
							bind:value={before}
						/>
					</div>
				</div>
				<div class="flex flex-wrap justify-end gap-2">
					<Button variant="ghost" size="sm" onclick={resetFilters}
						>{m.common_clear_filters()}</Button
					>
					<Button size="sm" onclick={applyFilters}>{m.common_apply_filters()}</Button>
				</div>
			</Popover.Content>
		</Popover.Root>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						variant="ghost"
						class="max-sm:col-span-2 max-sm:justify-self-end sm:ms-auto"
						disabled={(!instanceWide && !selectedOrganizationID) || Boolean(exporting)}
					>
						<ThemeIcon role="download" class="size-4" />
						{m.common_export()}
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="end">
				<DropdownMenu.Item onSelect={() => void exportAudit('csv')} data-testid="audit-export-csv"
					>{m.settings_audit_export_csv()}</DropdownMenu.Item
				>
				<DropdownMenu.Item onSelect={() => void exportAudit('json')} data-testid="audit-export-json"
					>{m.settings_audit_export_json()}</DropdownMenu.Item
				>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</div>

	{#if error}
		<InlineNotice tone={ownerRequired ? 'info' : itemsReady ? 'warning' : 'error'} message={error}>
			{#if !ownerRequired}{#snippet actions()}<Button
						variant="outline"
						size="sm"
						onclick={() => void retryLoad()}>{m.common_retry()}</Button
					>{/snippet}{/if}
		</InlineNotice>
	{/if}
	{#if loading && !itemsReady}
		<PageLoading layout="list" label={m.settings_audit_loading()} items={5} />
	{:else if itemsReady && items.length === 0}
		<p class="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
			{m.settings_audit_empty()}
		</p>
	{:else if itemsReady}
		<ul class="divide-y border-y" data-testid={scope.eventsTestID}>
			{#each items as event (event.source + event.id)}
				<li>
					<details class="group">
						<summary
							class="flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-md py-2 select-none focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
						>
							<span class="min-w-0 flex-1">
								<span
									class="block text-sm leading-5 font-medium wrap-anywhere first-letter:uppercase"
									>{actionLabel(event.action)}</span
								>
								<span class="block truncate text-xs text-muted-foreground"
									>{[personName(event.actor_user_id), workspaceName(event.resource.workspace_id)]
										.filter(Boolean)
										.join(' · ')}</span
								>
							</span>
							{#if event.result !== 'succeeded'}
								<Badge tone={event.result === 'failed' ? 'destructive' : 'neutral'}
									>{resultLabel(event.result)}</Badge
								>
							{/if}
							<time
								class="shrink-0 text-xs text-muted-foreground tabular-nums"
								datetime={event.occurred_at}>{formatDate(event.occurred_at)}</time
							>
							<ThemeIcon
								role="chevron-down"
								class="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
							/>
						</summary>
						<dl
							class="grid gap-x-6 gap-y-1.5 pt-1 pb-4 text-xs sm:grid-cols-[max-content_minmax(0,1fr)] [&_dd]:wrap-anywhere [&_dt]:text-muted-foreground"
						>
							<dt>{m.settings_audit_resource()}</dt>
							<dd>
								{event.resource.type}{event.resource.id ? ` · ${event.resource.id}` : ''}
							</dd>
							<dt>{m.settings_audit_actor()}</dt>
							<dd>{event.actor_user_id || m.settings_audit_system_actor()}</dd>
							{#if event.effective_actor_user_id && event.effective_actor_user_id !== event.actor_user_id}
								<dt>{m.settings_audit_effective_actor()}</dt>
								<dd>{event.effective_actor_user_id}</dd>
							{/if}
							<dt>{m.settings_audit_result()}</dt>
							<dd>{resultLabel(event.result)}</dd>
							{#if event.resource.workspace_id}
								<dt>{m.settings_audit_workspace()}</dt>
								<dd>{event.resource.workspace_id}</dd>
							{/if}
							{#if instanceWide && event.resource.organization_id}
								<dt>{m.settings_audit_organization()}</dt>
								<dd>{event.resource.organization_id}</dd>
							{/if}
							{#if changedFieldLabel(event)}
								<dt>{m.settings_audit_changes()}</dt>
								<dd>{changedFieldLabel(event)}</dd>
							{/if}
						</dl>
					</details>
				</li>
			{/each}
		</ul>
		{#if nextCursor}<Button
				variant="outline"
				disabled={loadingMore}
				onclick={() => void loadAudit({ append: true })}
				>{#if loadingMore}<ProtectedIcon
						icon="loading"
						class="size-4 animate-spin motion-reduce:animate-none"
					/>{/if}{m.settings_audit_load_older()}</Button
			>{/if}
	{/if}
</div>
