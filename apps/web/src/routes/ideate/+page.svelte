<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import Scratchpad from '#lib/scratchpad/scratchpad.svelte';
	import { auth } from '#lib/stores/auth.ts';
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { ideate } from '#lib/post-builder/ideate.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import PageContainer from '#lib/components/page-container.svelte';
	import { m } from '#lib/paraglide/messages.js';

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');

	const buildId = $derived(page.url.searchParams.get('build') || undefined);
	// The shell owns the single builder (see ideate-host.svelte) so generation
	// survives navigation; this page selects its context and gives it a place.
	$effect(() => {
		const workspace = workspaceId;
		const selected = buildId;
		if (!workspace) return;
		untrack(() => {
			if (!workspaceCtx.currentWorkspace?.can_edit) {
				void goto(resolveAppPath('/publications'), { replaceState: true });
				return;
			}
			if (!selected) return;
			ideate.open = false;
			// `?build=new` is the builder before it has a build, with its own idea and choices.
			ideate.select(
				selected === 'new'
					? { workspaceId: workspace, contextKey: 'navigation' }
					: { workspaceId: workspace, contextKey: selected, buildId: selected }
			);
		});
	});

	function mountBuilder(node: HTMLElement) {
		ideate.pageTarget = node;
		return {
			destroy() {
				if (ideate.pageTarget === node) ideate.pageTarget = undefined;
			}
		};
	}
</script>

<svelte:head>
	<title>{m.common_create()} · {appBranding.profile.display_name}</title>
</svelte:head>

<PageContainer title={m.common_create()} themeIconRole="sparkles" headerActionLayout="inline">
	{#snippet actions()}
		{#if buildId}<Button variant="outline" size="sm" href={resolveAppPath('/ideate')}
				>{m.scratchpad_back()}</Button
			>
		{:else}<Button variant="outline" size="sm" href={resolveAppPath('/voice-profiles')}
				>{m.ideate_voice_profiles()}</Button
			>{/if}
	{/snippet}
	{#if buildId}
		<div use:mountBuilder class="min-w-0"></div>
	{:else if workspaceId && workspaceCtx.currentWorkspace?.can_edit}
		{#key `${$auth.user?.id}:${workspaceId}`}<Scratchpad {workspaceId} />{/key}
	{/if}
</PageContainer>
