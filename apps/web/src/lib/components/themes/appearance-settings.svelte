<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import PageLoading from '#lib/components/page-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';

	// Theme and app branding are one Appearance page: how the app looks for
	// this workspace. Both sections load together behind one placeholder.
	let Themes = $state<typeof import('./theme-appearance-settings.svelte').default>();
	let Branding = $state<typeof import('../settings/AppBrandingSettings.svelte').default>();
	let failed = $state(false);

	async function load() {
		failed = false;
		try {
			const [themes, branding] = await Promise.all([
				import('./theme-appearance-settings.svelte'),
				import('../settings/AppBrandingSettings.svelte')
			]);
			Themes = themes.default;
			Branding = branding.default;
		} catch {
			failed = true;
		}
	}

	void load();
</script>

{#if failed}
	<InlineNotice tone="error" message={m.app_branding_load_error()}>
		{#snippet actions()}
			<Button variant="outline" size="sm" onclick={() => void load()}>{m.common_retry()}</Button>
		{/snippet}
	</InlineNotice>
{:else if Themes && Branding}
	<div class="space-y-12">
		<Themes />
		<div class="border-t pt-10"><Branding /></div>
	</div>
{:else}
	<PageLoading layout="sections" label={m.common_loading()} />
{/if}
