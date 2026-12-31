<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { mediaGenerationProvider } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ConnectDialog from '#lib/components/media-generation/connect-dialog.svelte';
	import SectionLoading from '#lib/components/section-loading.svelte';
	import SettingGroup from '#lib/components/setting-group.svelte';
	import SettingRow from '#lib/components/setting-row.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		changeMediaGenerationKey,
		mediaGenerationConnectionQuery
	} from '#lib/query/media-generation.ts';

	let { workspaceId }: { workspaceId: string } = $props();
	const connection = createQuery(() => mediaGenerationConnectionQuery(workspaceId));
	const provider = $derived(mediaGenerationProvider(connection.data)?.name ?? '');
	const ownKey = $derived(connection.data?.workspace_key ?? false);
	let connecting = $state(false);
	let removing = $state(false);

	async function remove() {
		try {
			await changeMediaGenerationKey(workspaceId, null);
			return { ok: true as const, successMessage: m.generation_key_removed() };
		} catch (cause) {
			return { ok: false as const, message: toUserMessage(cause, m.generation_key_failed()) };
		}
	}
</script>

<SettingGroup id="media-generation" title={m.generation_settings_title()}>
	{#if connection.data}
		<SettingRow
			label={m.generation_key_label({ provider })}
			description={ownKey
				? m.generation_key_saved()
				: connection.data.server_key
					? m.generation_key_server()
					: m.generation_connect_body({ provider })}
		>
			<div class="flex flex-wrap gap-2 @lg:justify-end">
				<Button
					variant="outline"
					size="sm"
					disabled={!connection.data.can_manage}
					onclick={() => (connecting = true)}
				>
					{ownKey ? m.accounts_zernio_replace() : m.generation_key_add()}
				</Button>
				{#if ownKey}
					<Button
						variant="ghost"
						size="sm"
						class="text-destructive"
						disabled={!connection.data.can_manage}
						onclick={() => (removing = true)}>{m.accounts_zernio_remove()}</Button
					>
				{/if}
			</div>
		</SettingRow>
	{:else if connection.isError}
		<InlineNotice tone="error" class="my-3" message={m.settings_workspace_load_failed()}>
			{#snippet actions()}<Button
					variant="outline"
					size="sm"
					onclick={() => void connection.refetch()}>{m.common_retry()}</Button
				>{/snippet}
		</InlineNotice>
	{:else}
		<SectionLoading rows={1} class="py-3" />
	{/if}
</SettingGroup>

{#if connection.data}
	<ConnectDialog bind:open={connecting} {workspaceId} connection={connection.data} />
{/if}
<DestructiveConfirmDialog
	bind:open={removing}
	title={m.generation_key_remove_title({ provider })}
	description={connection.data?.server_key
		? m.generation_key_remove_server()
		: m.generation_key_remove_body()}
	confirmLabel={m.accounts_zernio_remove()}
	mark="stop"
	onConfirm={remove}
/>
