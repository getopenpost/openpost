<script lang="ts">
	import { Tabs, TabsList, TabsTrigger } from '@openpost/ui/components/tabs';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import PageContainer from '#lib/components/page-container.svelte';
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

<svelte:head>
	<title
		>{m.repost_heading()} · {m.nav_automations()} · {appBranding.title(m.common_openpost())}</title
	>
</svelte:head>

<PageContainer title={m.repost_heading()} headerActionLayout="inline">
	{#snippet actions()}
		<Button href="/workflows" variant="ghost" size="sm" aria-label={m.workflows_back()}>
			<ThemeIcon role="arrow-left" class="size-4" />
			<span class="max-sm:sr-only">{m.workflows_back()}</span>
		</Button>
	{/snippet}
	{#snippet navigation()}
		<Tabs value={tab} onValueChange={(value) => (tab = value as typeof tab)}>
			<TabsList class="no-scrollbar">
				<TabsTrigger value="configure">{m.workflows_configure()}</TabsTrigger>
				<TabsTrigger value="runs">{m.workflows_runs()}</TabsTrigger>
			</TabsList>
		</Tabs>
	{/snippet}
	<div class="isolate min-w-0">
		<div hidden={tab !== 'configure'}>
			<RepostAutomationSettings
				{workspaceID}
				selectedPolicyID={page.url.searchParams.get('policy') ?? ''}
				template={page.url.searchParams.get('template') ?? ''}
			/>
		</div>
		{#if tab === 'runs'}<RepostHistory {workspaceID} />{/if}
	</div>
</PageContainer>
