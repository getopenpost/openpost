<script lang="ts">
	import { Tabs, TabsList, TabsTrigger } from '@openpost/ui/components/tabs';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { page } from '$app/state';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import RepostAutomationSettings from '#lib/components/repost-automation-settings.svelte';
	import RepostHistory from '#lib/workflows/repost-history.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	let tab = $state<'configure' | 'runs'>('configure');
	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
</script>

<svelte:head
	><title>{m.repost_heading()} · {m.nav_automations()} · {appBranding.profile.display_name}</title
	></svelte:head
>
<div class="flex min-h-full flex-col bg-background text-foreground">
	<header
		class="sticky top-0 z-10 flex min-h-14 flex-wrap items-center gap-2 border-b bg-card px-4 py-2 max-md:top-[calc(3rem+env(safe-area-inset-top))]"
	>
		<Button href="/workflows" variant="ghost" size="icon-sm" aria-label={m.workflows_back()}>
			<ThemeIcon role="arrow-left" class="size-4" />
		</Button>
		<h1 class="min-w-0 flex-1 truncate text-base font-semibold">
			<span class="sm:hidden">{m.common_reposts()}</span>
			<span class="hidden sm:inline">{m.repost_heading()}</span>
		</h1>
		<Tabs value={tab} onValueChange={(value) => (tab = value as typeof tab)}>
			<TabsList class="no-scrollbar">
				<TabsTrigger value="configure">{m.workflows_configure()}</TabsTrigger>
				<TabsTrigger value="runs">{m.workflows_runs()}</TabsTrigger>
			</TabsList>
		</Tabs>
	</header>
	<div class="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6">
		<div hidden={tab !== 'configure'}>
			<RepostAutomationSettings
				{workspaceID}
				selectedPolicyID={page.url.searchParams.get('policy') ?? ''}
				template={page.url.searchParams.get('template') ?? ''}
				hideHeading
			/>
		</div>
		{#if tab === 'runs'}<RepostHistory {workspaceID} />{/if}
	</div>
</div>
