<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { goto, onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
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
		<!-- Loaded apart from the page, so a visitor who is not signed in never downloads the composer. -->
		{#await import('#lib/components/compose-shell.svelte') then { default: ComposeShell }}
			<ComposeShell />
		{:catch}
			<div class="mx-auto w-full max-w-lg px-4 py-12">
				<InlineNotice tone="error" message={m.app_error_title()}>
					{#snippet actions()}
						<Button variant="outline" onclick={() => window.location.reload()}
							>{m.common_refresh()}</Button
						>
					{/snippet}
				</InlineNotice>
			</div>
		{/await}
	{/if}
</div>
