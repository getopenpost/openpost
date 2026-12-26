<script lang="ts">
	import { page } from '$app/state';
	import { appPage } from '#lib/frame/pages.ts';
</script>

<!-- The site says which page to open. Only the app's own `/` stays on this route, as both have an empty path. -->
{#if page.url.pathname === '/'}
	{#await appPage('/')?.() then module}
		{#if module}<module.default />{/if}
	{/await}
{/if}
