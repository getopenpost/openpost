<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import PageContainer from '#lib/components/page-container.svelte';
	import VoiceProfiles from '#lib/components/post-builder/voice-profiles.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';

	let voices = $state<VoiceProfiles>();
</script>

<svelte:head>
	<title>{appBranding.title(m.ideate_voice_profiles())}</title>
</svelte:head>

<PageContainer title={m.ideate_voice_profiles()} themeIconRole="user" headerActionLayout="inline">
	{#snippet actions()}
		{#if workspaceCtx.currentWorkspace?.can_edit}
			<Button variant="outline" onclick={() => voices?.newVoice()}>
				<ThemeIcon role="add" class="size-4" />
				{m.ideate_new_voice()}
			</Button>
		{/if}
	{/snippet}
	{#if workspaceCtx.currentWorkspace?.id}
		{#key `${$auth.user?.id}:${workspaceCtx.currentWorkspace.id}`}
			<VoiceProfiles bind:this={voices} workspaceId={workspaceCtx.currentWorkspace.id} />
		{/key}
	{/if}
</PageContainer>
