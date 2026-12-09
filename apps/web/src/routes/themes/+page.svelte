<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import ThemeStudio from '#lib/components/themes/theme-studio.svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
</script>

<svelte:head
	><title>{m.theme_studio_title()} · {appBranding.profile.display_name}</title></svelte:head
>
{#key workspaceCtx.currentWorkspace?.id}
	<ThemeStudio />
{/key}
