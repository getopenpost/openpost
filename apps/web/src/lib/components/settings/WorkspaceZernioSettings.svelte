<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { accountCatalogQueryKeys, accountProvidersQueryOptions } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import type { Workspace } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		accountCatalogQueryAPI,
		invalidateAccountMutationDependencies
	} from '#lib/query/accounts.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { auth, type AuthIdentityToken } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import AccountZernioDialog from '../account-zernio-dialog.svelte';
	import SectionHeader from '../section-header.svelte';
	import ZernioMark from '../zernio-mark.svelte';
	import InlineNotice from '../inline-notice.svelte';

	let { workspace }: { workspace: Workspace } = $props();
	const providers = createQuery(
		() => accountProvidersQueryOptions(accountCatalogQueryAPI, workspace.id),
		() => queryClient
	);
	const admin = $derived(
		providers.error ? undefined : providers.data?.find((p) => p.zernio_manage)
	);
	let editor = $state.raw<AuthIdentityToken>();

	function isCurrent(identity: AuthIdentityToken) {
		return (
			auth.isIdentityCurrent(identity) &&
			workspaceCtx.currentWorkspace?.id === workspace.id &&
			!!admin
		);
	}

	async function refresh(identity: AuthIdentityToken) {
		if (!isCurrent(identity)) return;
		await Promise.all([
			invalidateAccountMutationDependencies(queryClient, workspace.id),
			queryClient.invalidateQueries({
				queryKey: accountCatalogQueryKeys.providers(workspace.id),
				exact: true
			})
		]);
	}
</script>

{#if providers.error}
	<InlineNotice tone="warning" message={m.load_failed_account_providers()}>
		{#snippet actions()}
			<Button variant="outline" size="sm" onclick={() => providers.refetch()}
				>{m.common_retry()}</Button
			>
		{/snippet}
	</InlineNotice>
{:else if admin}
	<SectionHeader
		class="rounded-xl border bg-background p-4"
		headingLevel={3}
		title={m.accounts_zernio_for_workspace({ workspace: workspace.name })}
		description={m.accounts_zernio_description()}
	>
		{#snippet actions()}
			<Button
				variant="outline"
				size="sm"
				class="min-h-9 [@media(pointer:coarse)]:min-h-11"
				onclick={() => (editor = auth.captureIdentity())}
			>
				<ZernioMark />
				{admin.zernio_configured || admin.zernio_server_key
					? m.accounts_zernio_connect_manage()
					: m.accounts_zernio_connect_setup()}
			</Button>
		{/snippet}
	</SectionHeader>
	{#if editor && isCurrent(editor)}
		{@const identity = editor}
		<AccountZernioDialog
			workspaceID={workspace.id}
			serverKey={!!admin.zernio_server_key}
			configured={!!admin.zernio_configured}
			isCurrent={() => isCurrent(identity)}
			onClose={() => (editor = undefined)}
			onRefresh={() => refresh(identity)}
			onChange={async () => {
				await refresh(identity);
				if (editor === identity) editor = undefined;
			}}
		/>
	{/if}
{/if}
