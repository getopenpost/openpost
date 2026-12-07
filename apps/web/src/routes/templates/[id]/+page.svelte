<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { createQuery } from '@tanstack/svelte-query';
	import { screenshotTemplateDetailOptions } from '@openpost/query-catalog';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import PageLoading from '#lib/components/page-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { screenshotTemplateAPI } from '#lib/query/screenshot-templates.ts';
	import Editor from '#lib/screenshot-templates/editor.svelte';
	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	let openedWorkspace = $state('');
	$effect(() => {
		if (!workspaceId) return;
		if (!openedWorkspace) {
			openedWorkspace = workspaceId;
			return;
		}
		if (openedWorkspace !== workspaceId) void goto(resolveAppPath('/templates'));
	});
	const design = createQuery(() =>
		screenshotTemplateDetailOptions(screenshotTemplateAPI, workspaceId, page.params.id ?? '')
	);
</script>

<svelte:head
	><title>{design.data?.title ?? m.common_templates()} · {appBranding.profile.display_name}</title
	></svelte:head
>
{#if design.isPending && !design.data}<PageLoading
		layout="composer"
	/>{:else if design.isError && !design.data}<div class="p-4">
		<InlineNotice tone="error" message={m.templates_load_failed()}
			>{#snippet actions()}<Button variant="outline" onclick={() => design.refetch()}
					>{m.common_retry()}</Button
				><Button variant="ghost" href={resolveAppPath('/templates')}>{m.common_back()}</Button
				>{/snippet}</InlineNotice
		>
	</div>{:else if design.data}{#key `${workspaceId}:${design.data.id}`}<Editor
			design={design.data}
			returnToken={page.url.searchParams.get('return_token') ?? ''}
		/>{/key}{/if}
