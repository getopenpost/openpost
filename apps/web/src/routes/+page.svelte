<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { goto, onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import ComposeShell from '#lib/components/compose-shell.svelte';
	import { sidebarPreferences } from '#lib/stores/sidebar-preferences.svelte.ts';
	import { appEntryPath } from '#lib/app-navigation.ts';

	const openComposer = sidebarPreferences.shouldOpenComposer(page.url.search !== '');
	if (openComposer) sidebarPreferences.requestComposer();

	onNavigate(({ to, shallow, type }) => {
		if (shallow && type === 'goto') return;
		if (to?.url.pathname !== '/') sidebarPreferences.leaveComposer();
	});

	$effect(() => {
		const workspace = workspaceCtx.currentWorkspace;
		if (!openComposer || (workspace && !workspace.can_edit))
			void goto(resolveAppPath(appEntryPath(workspace, sidebarPreferences.landing)), {
				replaceState: true
			});
	});
</script>

<svelte:head>
	<title>{appBranding.profile.display_name}</title>
</svelte:head>

<div class="flex flex-1 flex-col overflow-hidden max-md:overflow-clip">
	{#if openComposer && workspaceCtx.currentWorkspace?.can_edit}
		<ComposeShell />
	{/if}
</div>
