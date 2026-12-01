<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { workflowConnectionsQueryOptions } from '@openpost/query-catalog';
	import { workflowQueryAPI } from '#lib/query/workflows.ts';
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
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const canAdmin = $derived(workspaceCtx.currentWorkspace?.role === 'admin');
	const query = createQuery(() => workflowConnectionsQueryOptions(workflowQueryAPI, workspaceID));
	let rotating = $state<Connection | null>(null);
	let dialogOrigin: HTMLElement | null = null;
	let adding = $state(false),
		name = $state(''),
		token = $state(''),
		host = $state(''),
		header = $state('X-API-Key'),
		kind = $state<'github' | 'bearer' | 'header' | 'basic'>('github'),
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
	async function save() {
		busy = true;
		error = '';
		try {
			if (rotating) await rotateConnection(workspaceID, rotating.id, token);
			else
				await createConnection(workspaceID, name, token, {
					kind,
					host,
					header_name: kind === 'header' ? header : ''
				});
			rotating = null;
			token = '';
			name = '';
			adding = false;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : m.workflows_operation_failed();
		} finally {
			busy = false;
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
	loading={query.isPending && !query.error}
>
	{#snippet actions()}<Button
			id="workflow-add-connection"
			disabled={!canAdmin}
			onclick={() => {
				rotating = null;
				adding = true;
				error = '';
				token = '';
			}}><ThemeIcon role="add" class="size-4" />{m.workflows_connection_add()}</Button
		>{/snippet}
	{#snippet navigation()}<AutomationsNavigation active="connections" />{/snippet}
	{#if (!adding && error) || query.error}<InlineNotice
			tone="error"
			message={error || String(query.error)}
		/>{/if}

	{#if query.data?.length}<Input
			class="mb-4 max-w-xs"
			aria-label={m.settings_instance_search()}
			placeholder={m.settings_instance_search()}
			bind:value={search}
		/>{/if}
	{#if query.isSuccess && !query.data.length}<EmptyState
			themeIconRole="link"
			title={m.workflows_no_connections()}
			actionLabel={canAdmin ? m.workflows_connection_add() : undefined}
			onAction={canAdmin
				? () => {
						rotating = null;
						adding = true;
						error = '';
						token = '';
					}
				: undefined}
		/>{:else}<div class="divide-y rounded-lg border">
			{#each connections as connection (connection.id)}<div class="flex items-center gap-3 p-4">
					<ThemeIcon role={connection.kind === 'github' ? 'github' : 'link'} class="size-5" />
					<div class="min-w-0 flex-1">
						<h2 class="truncate text-sm font-medium">{connection.name}</h2>
						<p class="mt-1 text-xs text-muted-foreground">
							{connection.kind} · {connection.host || 'api.github.com'}
						</p>
					</div>
					<Button
						size="sm"
						variant="ghost"
						disabled={!canAdmin}
						onclick={() => {
							rotating = connection;
							error = '';
							kind = connection.kind as typeof kind;
							adding = true;
							token = '';
						}}>{m.workflows_rotate_secret()}</Button
					><Tip label={m.common_delete()}>
						{#snippet trigger(tipProps)}
							<Button
								{...tipProps}
								size="icon-sm"
								variant="ghost"
								disabled={!canAdmin}
								aria-label={`${m.common_delete()}: ${connection.name}`}
								onclick={() => {
									deleting = connection;
									deleteOpen = true;
								}}><ThemeIcon role="delete" class="size-4" /></Button
							>
						{/snippet}
					</Tip>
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
		class="sm:max-w-lg"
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
			<Dialog.Title
				>{rotating
					? `${m.workflows_rotate_secret()}: ${rotating.name}`
					: m.workflows_connection_add()}</Dialog.Title
			>
			<Dialog.Description>{m.workflows_connections_help()}</Dialog.Description>
		</Dialog.Header>
		{#if error}<InlineNotice tone="error" message={error} />{/if}
		{@render credentialForm()}
	</Dialog.Content>
</Dialog.Root>

<DestructiveConfirmDialog
	bind:open={deleteOpen}
	title={`${m.common_delete()}: ${deleting?.name ?? ''}`}
	description={m.workflows_delete_connection_help()}
	onConfirm={async () => {
		if (!deleting) return { ok: false };
		await deleteConnection(workspaceID, deleting.id);
		return { ok: true };
	}}
/>

{#snippet credentialForm()}
	<form
		class="space-y-4"
		onsubmit={(event) => {
			event.preventDefault();
			void save();
		}}
	>
		{#if !rotating}<div class="space-y-2">
				<Label for="connection-name">{m.workflows_connection_name()}</Label><Input
					id="connection-name"
					required
					maxlength={100}
					bind:value={name}
				/>
			</div>
			<div class="space-y-2">
				<Label for="connection-kind">{m.workflows_connection_kind()}</Label><Choice
					id="connection-kind"
					label={m.workflows_connection_kind()}
					value={kind}
					options={[
						{ value: 'github', label: 'GitHub' },
						{ value: 'bearer', label: m.workflows_connection_bearer() },
						{ value: 'header', label: m.workflows_connection_header_auth() },
						{ value: 'basic', label: m.workflows_connection_basic() }
					]}
					onchange={(value) => (kind = value as typeof kind)}
				/>
			</div>
			{#if kind !== 'github'}<div class="space-y-2">
					<Label for="connection-host">{m.workflows_connection_host()}</Label><Input
						id="connection-host"
						required
						bind:value={host}
						placeholder="api.example.com"
					/>
				</div>{/if}
			{#if kind === 'header'}<div class="space-y-2">
					<Label for="connection-header">{m.workflows_connection_header()}</Label><Input
						id="connection-header"
						required
						bind:value={header}
					/>
				</div>{/if}
		{/if}
		<div class="space-y-2">
			<Label for="connection-secret"
				>{kind === 'github'
					? m.workflows_connection_github_token()
					: m.workflows_connection_secret()}</Label
			><Input
				id="connection-secret"
				type="password"
				autocomplete="new-password"
				required
				bind:value={token}
			/>{#if kind === 'basic'}<p class="text-xs text-muted-foreground">
					{m.workflows_connection_basic_help()}
				</p>{/if}
		</div>
		<Dialog.Footer>
			<Button
				variant="outline"
				onclick={() => {
					adding = false;
					token = '';
				}}>{m.common_cancel()}</Button
			>
			<Button type="submit" disabled={busy}>{m.workflows_save_connection()}</Button>
		</Dialog.Footer>
	</form>
{/snippet}
