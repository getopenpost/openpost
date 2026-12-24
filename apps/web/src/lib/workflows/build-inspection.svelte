<script lang="ts">
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { createQuery } from '@tanstack/svelte-query';
	import { publicationBuildQueryOptions } from '@openpost/query-catalog';
	import { publicationBuildQueryAPI } from '#lib/query/publication-builds.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { toUserMessage } from '#lib/errors.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import DataView from './data-view.svelte';
	import { m } from '#lib/paraglide/messages.js';
	let { workspaceID, buildID }: { workspaceID: string; buildID: string } = $props();
	let open = $state(false);
	const current = $derived(workspaceCtx.currentWorkspace?.id === workspaceID);
	const buildQuery = createQuery(() =>
		publicationBuildQueryOptions(
			publicationBuildQueryAPI,
			open && current ? workspaceID : '',
			open && current ? buildID : ''
		)
	);
	const build = $derived(
		buildQuery.data?.workspace_id === workspaceID && current ? buildQuery.data : undefined
	);
</script>

<Dialog.Root bind:open>
	<Dialog.Trigger
		>{#snippet child({ props })}<Button {...props} variant="outline" size="sm"
				>{m.workflows_inspect_build()}</Button
			>{/snippet}</Dialog.Trigger
	>
	<Dialog.Content class="flex flex-col overflow-hidden sm:max-w-lg">
		<Dialog.Header><Dialog.Title>{m.workflows_build_details()}</Dialog.Title></Dialog.Header>
		{#if buildQuery.isPending}<div role="status">
				<span class="sr-only">{m.common_loading()}</span><Skeleton class="h-72" />
			</div>
		{:else if buildQuery.error}<InlineNotice
				tone="error"
				message={toUserMessage(buildQuery.error, m.workflows_operation_failed())}
			>
				{#snippet actions()}<Button
						variant="outline"
						size="sm"
						onclick={() => {
							void buildQuery.refetch();
						}}>{m.common_retry()}</Button
					>{/snippet}
			</InlineNotice>
		{:else if build}<div class="min-h-0 overflow-auto">
				<DataView
					label={m.workflows_build_details()}
					value={{
						build_id: build.id,
						state: build.state,
						phase: build.phase,
						error_code: build.error_code,
						error_message: build.error_message,
						result: build.result
					}}
				/>
			</div>{/if}
	</Dialog.Content>
</Dialog.Root>
