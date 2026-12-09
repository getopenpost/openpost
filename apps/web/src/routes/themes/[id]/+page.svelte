<script lang="ts">
	import { page } from '$app/state';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import ThemeStudioEditor from '#lib/components/themes/theme-studio-editor.svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	const themeID = $derived(page.params.id ?? '');
</script>

<svelte:head
	><title>{m.theme_studio_title()} · {appBranding.profile.display_name}</title></svelte:head
>
{#key `${workspaceCtx.currentWorkspace?.id}:${themeID}`}
	<ThemeStudioEditor {themeID} />
{/key}
