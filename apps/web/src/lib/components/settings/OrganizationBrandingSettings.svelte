<script lang="ts">
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import AppBrandingSettings from './AppBrandingSettings.svelte';

	// How the app looks across the organization: its name and logo, and the
	// themes every workspace can pick from (built and defaulted in Theme Studio).
</script>

<div class="space-y-10">
	<AppBrandingSettings />
	<section
		class="flex flex-wrap items-center justify-between gap-4 border-t pt-8"
		aria-label={m.theme_studio_title()}
		data-testid="theme-studio-entry"
	>
		<div class="min-w-0">
			<p class="text-sm font-medium">{m.theme_studio_title()}</p>
			<p class="mt-0.5 text-sm text-muted-foreground">{m.theme_studio_open_description()}</p>
		</div>
		<Button intent="ordinary" href={resolveAppPath('/themes')}>{m.theme_studio_open()}</Button>
	</section>
</div>
