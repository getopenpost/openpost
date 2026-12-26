<script lang="ts">
	import OrganizationThemeSettings from '#lib/components/themes/organization-theme-settings.svelte';
	import AppBrandingSettings from './AppBrandingSettings.svelte';

	// How the app looks across the organization: its name and logo, and its own themes.
</script>

<div class="space-y-10">
	<AppBrandingSettings />
	<OrganizationThemeSettings />
</div>
