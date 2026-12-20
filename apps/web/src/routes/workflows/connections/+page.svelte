<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { workflowConnectionsQueryOptions } from '@openpost/query-catalog';
	import { workflowQueryAPI } from '#lib/query/workflows.ts';
	import { CreationAttempt } from '#lib/query/creation-attempt.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import {
		createConnection,
		rotateConnection,
		deleteConnection,
		type Connection
	} from '#lib/workflows/api.ts';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import AutomationsNavigation from '#lib/workflows/automations-navigation.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import Choice from '#lib/workflows/choice.svelte';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const canAdmin = $derived(workspaceCtx.currentWorkspace?.role === 'admin');
	const query = createQuery(() => workflowConnectionsQueryOptions(workflowQueryAPI, workspaceID));
	type Method = 'github' | 'bearer' | 'header' | 'basic';
	const methods = $derived([
		{ value: 'github', label: 'GitHub' },
		{ value: 'bearer', label: m.workflows_connection_bearer() },
		{ value: 'header', label: m.workflows_connection_header_auth() },
		{ value: 'basic', label: m.workflows_connection_basic() }
	] satisfies { value: Method; label: string }[]);
	let rotating = $state<Connection | null>(null);
	let dialogOrigin: HTMLElement | null = null;
	let adding = $state(false),
		name = $state(''),
		token = $state(''),
		host = $state(''),
		header = $state('X-API-Key'),
		kind = $state<Method>('github'),
		search = $state(''),
		error = $state(''),
		busy = $state(false),
		deleteOpen = $state(false),
		deleting = $state<Connection | null>(null);
	const connections = $derived(
		(query.data ?? []).filter((connection) =>
			`${connection.name} ${connection.kind} ${connection.host}`
				.toLowerCase()
				.includes(search.toLowerCase())
		)
	);
	const creation = new CreationAttempt();
	const actorID = $derived($auth.user?.id);
	const scope = $derived({ actorID, workspaceID, canAdmin });
	$effect(() => {
		void scope;
		creation.reset();
		busy = false;
		adding = false;
		rotating = null;
		token = '';
		error = '';
		deleteOpen = false;
		deleting = null;
		search = '';
	});

	function openConnection(connection: Connection | null = null) {
		creation.reset();
		rotating = connection;
		name = '';
		host = '';
		header = 'X-API-Key';
		kind = methods.find((method) => method.value === connection?.kind)?.value ?? 'github';
		token = '';
		error = '';
		adding = true;
	}

	async function save() {
		if (busy || !canAdmin || !adding) return;
		const startedIn = scope;
		busy = true;
		error = '';
		try {
			if (rotating) await rotateConnection(workspaceID, rotating.id, token);
			else {
				const fields = {
					name,
					kind,
					host: kind === 'github' ? '' : host,
					header_name: kind === 'header' ? header : ''
				};
				const { key } = creation.begin([workspaceID, fields]);
				await createConnection(workspaceID, { ...fields, token }, key);
				creation.reset(key);
			}
			if (scope !== startedIn) return;
			token = '';
			name = '';
			adding = false;
		} catch (cause) {
			if (!adding || scope !== startedIn) return;
			error = cause instanceof Error ? cause.message : m.workflows_operation_failed();
		} finally {
			if (scope === startedIn) busy = false;
		}
	}
</script>

<svelte:head
	><title
		>{m.workflows_connections()} · {m.nav_automations()} · {appBranding.profile.display_name}</title
	></svelte:head
>
<PageContainer
	title={m.nav_automations()}
	themeIconRole="repeat"
	headerActionLayout="inline"
	loading={query.isPending && !query.error}
>
	{#snippet actions()}
		{#if canAdmin}
			<Button
				id="workflow-add-connection"
				aria-label={m.workflows_connection_add()}
				onclick={() => openConnection()}
			>
				<ThemeIcon role="add" class="size-4" />
				<span class="sm:hidden">{m.common_add()}</span>
				<span class="hidden sm:inline">{m.workflows_connection_add()}</span>
			</Button>
		{/if}
	{/snippet}
	{#snippet navigation()}<AutomationsNavigation active="connections" />{/snippet}
	{#if query.error}<InlineNotice tone="error" message={String(query.error)} />{/if}

	{#if query.data?.length}<Input
			class="mb-4 max-w-xs"
			aria-label={m.common_search()}
			placeholder={m.common_search()}
			bind:value={search}
		/>{/if}
	{#if query.isSuccess && !query.data.length}<EmptyState
			themeIconRole="link"
			title={m.workflows_no_connections()}
			description={canAdmin ? m.workflows_connections_empty_help() : m.tip_admins_only()}
		/>{:else}<div class="divide-y rounded-lg border">
			{#each connections as connection (connection.id)}<div
					class="flex flex-wrap items-center gap-3 p-4"
				>
					<ThemeIcon
						role={connection.kind === 'github' ? 'github' : 'link'}
						class="size-5 shrink-0"
					/>
					<div class="min-w-0 flex-[1_1_12rem]">
						<h2 class="truncate text-sm font-medium">{connection.name}</h2>
						<p class="mt-1 text-xs wrap-anywhere text-muted-foreground">
							{connection.kind} · {connection.host || 'api.github.com'}
						</p>
					</div>
					{#if canAdmin}
						<div class="ms-auto flex items-center gap-1">
							<Button size="sm" variant="ghost" onclick={() => openConnection(connection)}
								>{m.workflows_rotate_secret()}</Button
							><Button
								size="icon-sm"
								variant="ghost"
								aria-label={`${m.common_delete()}: ${connection.name}`}
								onclick={() => {
									deleting = connection;
									deleteOpen = true;
								}}><ThemeIcon role="delete" class="size-4" /></Button
							>
						</div>
					{/if}
				</div>{/each}{#if query.isSuccess && !connections.length}<p
					class="p-6 text-sm text-muted-foreground"
				>
					{m.workflows_no_match()}
				</p>{/if}
		</div>{/if}
</PageContainer>
<Dialog.Root
	bind:open={adding}
	onOpenChange={(open) => {
		if (!open) {
			token = '';
			error = '';
		}
	}}
>
	<Dialog.Content
		mobileLayout="sheet"
		class="sm:max-w-md"
		aria-busy={busy}
		showCloseButton={!busy}
		escapeKeydownBehavior={busy ? 'ignore' : 'close'}
		interactOutsideBehavior={busy ? 'ignore' : 'close'}
		onOpenAutoFocus={() => {
			dialogOrigin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		}}
		onCloseAutoFocus={(event) => {
			event.preventDefault();
			(dialogOrigin?.isConnected
				? dialogOrigin
				: document.getElementById('workflow-add-connection')
			)?.focus();
		}}
	>
		<Dialog.Header class="pe-10 text-start">
			<Dialog.Title class="text-base font-semibold wrap-anywhere"
				>{rotating
					? `${m.workflows_rotate_secret()}: ${rotating.name}`
					: m.workflows_connection_add()}</Dialog.Title
			>
		</Dialog.Header>
		{#if error}<InlineNotice tone="error" message={error} />{/if}
		{@render credentialForm()}
	</Dialog.Content>
</Dialog.Root>

<DestructiveConfirmDialog
	bind:open={deleteOpen}
	title={`${m.common_delete()}: ${deleting?.name ?? ''}`}
	description={m.workflows_delete_credential_help()}
	onConfirm={async () => {
		if (!canAdmin || !deleting) return { ok: false };
		await deleteConnection(workspaceID, deleting.id);
		return { ok: true };
	}}
/>

{#snippet credentialForm()}
	<form
		class="grid min-w-0 gap-4"
		onsubmit={(event) => {
			event.preventDefault();
			void save();
		}}
	>
		{#if !rotating}<div class="grid min-w-0 gap-1.5">
				<Label for="connection-name">{m.workflows_connection_name()}</Label><Input
					id="connection-name"
					placeholder={kind === 'github' ? m.workflows_github() : undefined}
					autocomplete="off"
					required
					maxlength={100}
					disabled={busy}
					bind:value={name}
				/>
			</div>
			<div class="grid min-w-0 gap-1.5">
				<Label for="connection-kind">{m.common_authentication()}</Label><Choice
					id="connection-kind"
					label={m.common_authentication()}
					value={kind}
					options={methods}
					disabled={busy}
					onchange={(value) => {
						const method = methods.find((method) => method.value === value);
						if (!method || method.value === kind) return;
						token = '';
						kind = method.value;
					}}
				/>
			</div>
			{#if kind !== 'github'}<div class="grid min-w-0 gap-1.5">
					<Label for="connection-host">{m.workflows_connection_host()}</Label><Input
						id="connection-host"
						autocapitalize="none"
						spellcheck={false}
						maxlength={253}
						required
						disabled={busy}
						bind:value={host}
						placeholder="api.example.com"
					/>
				</div>{/if}
			{#if kind === 'header'}<div class="grid min-w-0 gap-1.5">
					<Label for="connection-header">{m.workflows_connection_header()}</Label><Input
						id="connection-header"
						autocapitalize="none"
						spellcheck={false}
						maxlength={100}
						required
						disabled={busy}
						bind:value={header}
					/>
				</div>{/if}
		{/if}
		<div class="grid min-w-0 gap-1.5">
			<Label for="connection-secret"
				>{kind === 'github'
					? m.workflows_connection_github_token()
					: kind === 'bearer'
						? m.workflows_connection_bearer()
						: m.workflows_connection_secret()}</Label
			><Input
				id="connection-secret"
				type="password"
				aria-describedby={kind === 'basic' || kind === 'github'
					? 'connection-auth-help'
					: undefined}
				autocomplete="new-password"
				required
				disabled={busy}
				oninput={() => creation.reset()}
				bind:value={token}
			/>{#if kind === 'github'}
				<p id="connection-auth-help" class="text-xs text-muted-foreground">
					{m.workflows_github_access()}
					<a
						href="https://github.com/settings/personal-access-tokens/new"
						target="_blank"
						rel="noopener noreferrer"
						class="font-medium text-foreground underline underline-offset-2"
						>{m.workflows_github_token_link()}</a
					>
				</p>
			{:else if kind === 'basic'}<p id="connection-auth-help" class="text-xs text-muted-foreground">
					{m.workflows_connection_basic_help()}
				</p>{/if}
			<Dialog.Description class="leading-5">{m.workflows_connections_help()}</Dialog.Description>
		</div>
		<Dialog.Footer class="flex-row flex-wrap justify-end pt-1">
			<Button
				type="button"
				disabled={busy}
				variant="ghost"
				onclick={() => {
					adding = false;
					error = '';
					token = '';
				}}>{m.common_cancel()}</Button
			>
			<Button type="submit" disabled={busy}
				>{busy ? m.common_saving() : m.workflows_save_connection()}</Button
			>
		</Dialog.Footer>
	</form>
{/snippet}
