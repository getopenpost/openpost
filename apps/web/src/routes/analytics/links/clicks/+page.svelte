<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import PageContainer from '#lib/components/page-container.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import ClickReport from '#lib/tracked-links/click-report.svelte';
	import { linkReportQuery } from '#lib/query/tracked-links.ts';
	import LinksNavigation from '#lib/tracked-links/links-navigation.svelte';

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	let days = $state(30);
	const query = createQuery(() => linkReportQuery(workspaceId, { days }));
</script>

<svelte:head>
	<title>{m.common_clicks()} · {appBranding.profile.display_name}</title>
</svelte:head>

<PageContainer title={m.compose_ai_context_links()} themeIconRole="link">
	{#snippet navigation()}<LinksNavigation active="clicks" />{/snippet}
	<ClickReport
		report={query.data}
		{days}
		ondays={(value) => (days = value)}
		error={query.isError ? query.error : undefined}
		onretry={() => void query.refetch()}
		filename="links"
	/>
</PageContainer>
