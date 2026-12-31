<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { goto, onNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { staysOnPage } from '#lib/back-to-close.svelte.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { sidebarPreferences } from '#lib/stores/sidebar-preferences.svelte.ts';
	import { appEntryPath } from '#lib/app-navigation.ts';
	import { hasStartReads } from '#lib/start-reads.ts';

	// A new post takes its own address once it is saved, on the same history entry. Coming back to
	// that entry finds a fresh page without the post, so the post opens at its address instead.
	const savedPost = page.shallow?.url.pathname === resolve('/') ? undefined : page.shallow?.url;
	const openComposer = sidebarPreferences.shouldOpenComposer(page.url.search !== '');
	// These addresses lose their parameters once the composer has read them.
	if (page.url.search !== '') sidebarPreferences.requestComposer();

	onNavigate((navigation) => {
		if (staysOnPage(navigation)) return;
		if (navigation.to?.url.pathname !== '/') sidebarPreferences.leaveComposer();
	});

	// The first screen of a visit arrives whole instead of filling in piece by piece. Its text box
	// takes words meanwhile, and a slow read holds the rest back for a second at most.
	const LONGEST_WAIT_MS = 1_000;
	async function loadComposer() {
		// Loaded apart from the page, so a visitor who is not signed in never downloads the composer.
		const composer = await import('#lib/components/compose-shell.svelte');
		const workspaceId = workspaceCtx.currentWorkspace?.id;
		if (workspaceId && hasStartReads())
			await Promise.race([
				composer.loadComposerStart(workspaceId),
				new Promise((done) => setTimeout(done, LONGEST_WAIT_MS))
			]);
		return composer;
	}

	$effect(() => {
		if (savedPost) return void goto(savedPost.href, { replace: true });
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
	{#if !savedPost && openComposer && workspaceCtx.currentWorkspace?.can_edit}
		{#await loadComposer() then { default: ComposeShell }}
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
